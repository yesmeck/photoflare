/**
 * Photos that look alike without being the same file. Like library.ts, every function takes the owner's `userId` and
 * must filter by it. This only ever groups photos for someone to look at; it never removes one.
 *
 * A new photo is not compared with the whole library. Two fingerprints at most 7 bits apart have a quarter with at
 * most one differing bit, so it is enough to look each quarter up in its index, as it is and with each bit flipped.
 */
import { SIMILAR_BITS } from "../fingerprint";
import type { Fingerprint, Page, PhotoGroup, Unchecked } from "../shared";
import { SELECT, toPhoto, type PhotoRow } from "./library";

/** Thousands of near-identical scans share a quarter; past this many, one more comparison adds nothing to their group. */
const MAX_CANDIDATES = 1000;
/** How much of a group is shown at once. */
const MAX_MEMBERS = 60;
const GROUPS = 20;
const UNCHECKED = 500;

const FLIPS = `(VALUES (0), ${Array.from({ length: 16 }, (_, bit) => `(${1 << bit})`).join(", ")})`;
const xor = (a: string, b: string) => `((${a} | ${b}) - (${a} & ${b}))`;
const half = (high: string, low: string) => `(${xor(`f.${high}`, `me.${high}`)} << 16 | ${xor(`f.${low}`, `me.${low}`)})`;

/** The photos similar to one that wasn't compared yet, itself included. SQLite can't count bits, hence the arithmetic. */
const NEAR = `WITH me AS (
    SELECT * FROM fingerprints WHERE photo_id = ?1 AND user_id = ?2 AND compared = 0 AND q0 IS NOT NULL
  ), candidates AS (
    ${["q0", "q1", "q2", "q3"]
      .map(
        (q) => `SELECT * FROM (SELECT f.photo_id AS id, ${half("q0", "q1")} AS a, ${half("q2", "q3")} AS b
      FROM me CROSS JOIN ${FLIPS} flip CROSS JOIN fingerprints f ON f.user_id = me.user_id AND f.${q} = ${xor(`me.${q}`, "flip.column1")}
      LIMIT ${MAX_CANDIDATES})`,
      )
      .join("\n    UNION ")}
  ), pairs AS (SELECT id, a - ((a >> 1) & 0x55555555) AS a, b - ((b >> 1) & 0x55555555) AS b FROM candidates),
  nibbles AS (SELECT id, (a & 0x33333333) + ((a >> 2) & 0x33333333) + (b & 0x33333333) + ((b >> 2) & 0x33333333) AS n FROM pairs),
  bytes AS (SELECT id, (n & 0x0f0f0f0f) + ((n >> 4) & 0x0f0f0f0f) AS n FROM nibbles)
  SELECT id FROM bytes WHERE ((n * 0x01010101) >> 24) & 255 <= ${SIMILAR_BITS}`;

/** Stores what photos look like and puts them in groups with the ones they resemble. Safe to repeat. */
export async function saveFingerprints(env: Env, userId: string, list: Fingerprint[]): Promise<void> {
  const ids = JSON.stringify(list.map((f) => f.id));
  const rows = list.map(({ id, bits }) => ({ id, q: bits && [0, 4, 8, 12].map((at) => parseInt(bits.slice(at, at + 4), 16)) }));
  // `+user_id` keeps SQLite from walking through all of someone's photos to find the few named here.
  // Everything is stored before anything is looked up, so of two photos arriving together at least one finds the other.
  const [, ...found] = await env.DB.batch<{ id: string }>([
    env.DB.prepare(
      `INSERT OR IGNORE INTO fingerprints (photo_id, user_id, q0, q1, q2, q3)
       SELECT p.id, p.user_id, value ->> '$.q[0]', value ->> '$.q[1]', value ->> '$.q[2]', value ->> '$.q[3]'
       FROM json_each(?) CROSS JOIN photos p ON p.id = value ->> '$.id'
       WHERE +p.user_id = ? AND p.status = 'ready' AND p.kind = 'image'`,
    ).bind(JSON.stringify(rows), userId),
    ...list.map(({ id }) => env.DB.prepare(NEAR).bind(id, userId)),
  ]);
  const alike = found.map(({ results }) => results.map((r) => r.id)).filter((near) => near.length > 1);
  await env.DB.batch([
    // By photo rather than by group, because another request may have joined those groups in the meantime.
    ...alike.map((near) =>
      env.DB.prepare(
        `WITH near AS (SELECT photo_id, group_id FROM fingerprints WHERE photo_id IN (SELECT value FROM json_each(?1)))
         UPDATE fingerprints SET group_id = (SELECT coalesce(min(group_id), ?2) FROM near)
         WHERE +user_id = ?3 AND photo_id IN (
           SELECT photo_id FROM near
           UNION SELECT photo_id FROM fingerprints WHERE user_id = ?3 AND group_id IN (SELECT group_id FROM near)
         )`,
      ).bind(JSON.stringify(near), crypto.randomUUID(), userId),
    ),
    env.DB.prepare("UPDATE fingerprints SET compared = 1 WHERE +user_id = ? AND photo_id IN (SELECT value FROM json_each(?))").bind(userId, ids),
  ]);
}

/** Groups with something new in them. What is in the trash doesn't count, and comes back when it is restored. */
const OPEN_GROUPS = `SELECT f.group_id AS id, count(*) AS count, max(p.taken_at) AS latest
  FROM fingerprints f JOIN photos p ON p.id = f.photo_id
  WHERE f.user_id = ? AND f.group_id IS NOT NULL AND p.deleted_at IS NULL
  GROUP BY f.group_id HAVING count(*) > 1 AND min(f.kept) = 0`;

export async function countGroups(env: Env, userId: string): Promise<number> {
  return (await env.DB.prepare(`SELECT count(*) AS n FROM (${OPEN_GROUPS})`).bind(userId).first<number>("n")) ?? 0;
}

/** Newest first; in each group the largest picture first. */
export async function listGroups(env: Env, userId: string, cursor?: string): Promise<Page<PhotoGroup>> {
  const { results } = await env.DB.prepare(
    `SELECT * FROM (${OPEN_GROUPS}) ${cursor ? "WHERE (latest, id) < (?, ?)" : ""} ORDER BY latest DESC, id DESC LIMIT ?`,
  )
    .bind(userId, ...(cursor ? after(cursor) : []), GROUPS + 1)
    .all<{ id: string; count: number; latest: string }>();
  const groups = results.slice(0, GROUPS);
  const members = await env.DB.prepare(
    `SELECT * FROM (
       SELECT m.*, f.group_id, row_number() OVER (PARTITION BY f.group_id ORDER BY m.width * m.height DESC, m.size DESC, m.id) AS place
       FROM fingerprints f JOIN (${SELECT}) m ON m.id = f.photo_id
       WHERE f.user_id = ? AND f.group_id IN (SELECT value FROM json_each(?)) AND m.deleted_at IS NULL
     ) WHERE place <= ? ORDER BY group_id, place`,
  )
    .bind(userId, JSON.stringify(groups.map((g) => g.id)), MAX_MEMBERS)
    .all<PhotoRow & { group_id: string }>();
  const last = groups.at(-1);
  return {
    photos: groups.map(({ id, count }) => ({ id, count, photos: members.results.filter((m) => m.group_id === id).map((row) => toPhoto(row, userId)) })),
    nextCursor: results.length > GROUPS && last ? `${last.latest}_${last.id}` : null,
  };
}

/** Hides a group until another photo joins it, or shows it again. */
export async function keepGroup(env: Env, userId: string, id: string, kept: boolean): Promise<void> {
  await env.DB.prepare(
    `UPDATE fingerprints SET kept = ? WHERE user_id = ? AND group_id = ?
     AND photo_id IN (SELECT id FROM photos WHERE deleted_at IS NULL)`,
  )
    .bind(Number(kept), userId, id)
    .run();
}

/** Photos from before fingerprints, or whose upload was cut off right after the commit. The first page has their number. */
export async function listUnchecked(env: Env, userId: string, cursor?: string): Promise<Unchecked> {
  const from = `FROM photos p WHERE p.user_id = ? AND p.status = 'ready' AND p.deleted_at IS NULL AND p.kind = 'image'
    AND NOT EXISTS (SELECT 1 FROM fingerprints f WHERE f.photo_id = p.id AND f.compared = 1)`;
  const [page, total] = await env.DB.batch<{ id: string; taken_at: string; n: number }>([
    env.DB.prepare(`SELECT p.id, p.taken_at ${from} ${cursor ? "AND (p.taken_at, p.id) < (?, ?)" : ""} ORDER BY p.taken_at DESC, p.id DESC LIMIT ?`)
      .bind(userId, ...(cursor ? after(cursor) : []), UNCHECKED),
    ...(cursor ? [] : [env.DB.prepare(`SELECT count(*) AS n ${from}`).bind(userId)]),
  ]);
  const rows = page!.results;
  const last = rows.at(-1);
  return {
    ids: rows.map((r) => r.id),
    nextCursor: rows.length === UNCHECKED && last ? `${last.taken_at}_${last.id}` : null,
    total: total?.results[0]?.n ?? null,
  };
}

const after = (cursor: string) => {
  const [at = "", id = ""] = cursor.split("_");
  return [at, id];
};
