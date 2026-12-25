/**
 * Everything that reads or writes the library: D1 rows and the R2 objects they own.
 * Libraries are private, so every function here takes the owner's `userId` and must filter by it.
 * The exceptions are the share-link lookups, which are keyed by a secret token, `purge`, and albums several people
 * add to: those open up through `OPEN_ALBUMS`, and `toPhoto` blanks what others' photos would give away.
 */
import {
  MAX_BULK,
  MIMES,
  TRASH_DAYS,
  VARIANTS,
  type Album,
  type Area,
  type BulkAction,
  type Cluster,
  type Memory,
  type Month,
  type NewPhoto,
  type Page,
  type Photo,
  type Places,
  type SharedPhoto,
  type Summary,
  type Variant,
} from "../shared";
import { contentWord, countWaiting, queuePhoto } from "./contents";
import { dating } from "./dates";

const DAY = 24 * 60 * 60 * 1000;

export interface PhotoRow {
  id: string;
  user_id: string;
  hash: string;
  status: "uploading" | "ready";
  kind: "image" | "video";
  filename: string;
  mime: string;
  size: number;
  width: number;
  height: number;
  duration: number | null;
  /** Empty for a photo without a date, which makes it the last one everywhere. */
  taken_at: string;
  created_at: number;
  lat: number | null;
  lon: number | null;
  camera: string | null;
  lens: string | null;
  exposure: string | null;
  description: string;
  favorite: number;
  deleted_at: number | null;
  date_known: number | null;
  date_from: "name" | "file" | "none" | null;
  file_time: string | null;
  tags?: string;
  owner_name?: string;
}

const ACTIVE = "(SELECT id FROM users WHERE status = 'active')";

/** Ids of the albums someone can look at and add to: their own and those they contribute to. Takes their id twice. */
const OPEN_ALBUMS = `(SELECT id FROM albums WHERE user_id = ? UNION ALL
  SELECT m.album_id FROM album_members m JOIN albums o ON o.id = m.album_id WHERE m.user_id = ? AND o.user_id IN ${ACTIVE})`;

export interface Filter {
  q?: string;
  tag?: string;
  album?: string;
  favorite?: boolean;
  kind?: string;
  trash?: boolean;
  /** The person's own date, YYYY-MM-DD: only photos taken on that day in earlier years. */
  onThisDay?: string;
  /** Only photos taken here. */
  area?: Area;
}

export function objectKey(photo: Pick<PhotoRow, "id" | "mime">, variant: Variant): string {
  return variant === "original"
    ? `originals/${photo.id}.${MIMES[photo.mime]?.ext ?? "bin"}`
    : `${variant}s/${photo.id}`;
}

/** Apps from before photos could be without a date need one to show, so those still get the file's time. */
function dateOf(row: PhotoRow): Pick<Photo, "takenAt" | "dateFrom"> {
  if (!row.taken_at) return { takenAt: row.file_time ?? "1970-01-01T00:00:00", dateFrom: "none" };
  return { takenAt: row.taken_at, dateFrom: row.date_known === 0 ? (row.date_from ?? "unsure") : undefined };
}

/** The photo as `userId` may see it. */
export function toPhoto(row: PhotoRow, userId: string): Photo {
  if (row.user_id !== userId) {
    return {
      ...toShared({ ...row, ...dateOf(row) }),
      filename: "", mime: "", size: 0, duration: null, lat: null, lon: null, camera: null, lens: null, exposure: null,
      favorite: false, deletedAt: null, tags: [], addedBy: row.owner_name ?? "",
    };
  }
  return {
    id: row.id,
    kind: row.kind,
    filename: row.filename,
    mime: row.mime,
    size: row.size,
    width: row.width,
    height: row.height,
    duration: row.duration,
    ...dateOf(row),
    lat: row.lat,
    lon: row.lon,
    camera: row.camera,
    lens: row.lens,
    exposure: row.exposure,
    description: row.description,
    favorite: row.favorite === 1,
    deletedAt: row.deleted_at,
    tags: JSON.parse(row.tags ?? "[]") as string[],
    addedBy: null,
  };
}

export const SELECT = `SELECT p.*, (SELECT json_group_array(tag) FROM photo_tags t WHERE t.photo_id = p.id) AS tags,
  (SELECT name FROM users u WHERE u.id = p.user_id) AS owner_name FROM photos p`;

/**
 * The same day in the years before, as the start of a `taken_at`. 29 February has its turn on the 28th in years
 * without one, or its photos would come back only every fourth year.
 */
export function earlierDays(date: string): string[] {
  const year = Number(date.slice(0, 4));
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  const days = date.endsWith("-02-28") && !leap ? ["-02-28", "-02-29"] : [date.slice(4)];
  return Array.from({ length: 200 }, (_, i) => String(year - 1 - i).padStart(4, "0")).flatMap((y) => days.map((day) => y + day));
}

function inside([west, south, east, north]: Area): { sql: string; args: number[] } {
  const lon = west <= east ? "p.lon >= ? AND p.lon <= ?" : "(p.lon >= ? OR p.lon <= ?)";
  return { sql: `p.lat IS NOT NULL AND p.lat >= ? AND p.lat <= ? AND ${lon}`, args: [south, north, west, east] };
}

function where(userId: string, filter: Filter): { sql: string; args: unknown[] } {
  // What others' photos may be found by. Any other filter asks about something private, so it only covers one's own.
  const { album, q: _q, kind: _kind, ...asked } = filter;
  const parts = ["p.status = 'ready'", `p.deleted_at IS ${filter.trash ? "NOT NULL" : "NULL"}`];
  const args: unknown[] = [];
  if (filter.album) {
    parts.push("p.id IN (SELECT photo_id FROM album_photos WHERE album_id = ?)");
    args.push(filter.album);
  }
  if (album && !Object.values(asked).some(Boolean)) {
    // The unary plus keeps SQLite from walking everyone's timeline instead of the album.
    parts.push(`? IN ${OPEN_ALBUMS}`, `+p.user_id IN ${ACTIVE}`);
    args.push(album, userId, userId);
  } else {
    // The plus keeps SQLite from walking the whole library when the few photos of a day are looked up directly.
    parts.push(filter.onThisDay ? "+p.user_id = ?" : "p.user_id = ?");
    args.push(userId);
  }
  if (filter.favorite) parts.push("p.favorite = 1");
  if (filter.kind) {
    parts.push("p.kind = ?");
    args.push(filter.kind);
  }
  if (filter.tag) {
    parts.push("EXISTS (SELECT 1 FROM photo_tags t WHERE t.photo_id = p.id AND t.tag = ?)");
    args.push(filter.tag);
  }
  if (filter.onThisDay) {
    // One short index range per year. A file's own time says nothing about when the photo was taken, so it doesn't count.
    parts.push(`p.date_known IS NOT 0 AND p.id IN (
      SELECT x.id FROM json_each(?) d CROSS JOIN photos x
      WHERE x.user_id = ? AND x.status = 'ready' AND x.taken_at >= d.value AND x.taken_at < d.value || 'U')`);
    args.push(JSON.stringify(earlierDays(filter.onThisDay)), userId);
  }
  if (filter.area) {
    const here = inside(filter.area);
    parts.push(here.sql);
    args.push(...here.args);
  }
  // instr rather than LIKE: D1 caps LIKE patterns at 50 bytes. Every word must match somewhere.
  // In someone else's photo only what is shown of it can match, or searching would reveal the rest.
  for (const word of (filter.q ?? "").toLowerCase().split(/\s+/).filter(Boolean).slice(0, 8)) {
    parts.push(`(instr(lower(p.description || ' ' || p.taken_at), ?) > 0 OR (p.user_id = ? AND (
      instr(lower(p.filename || ' ' || p.description || ' ' || coalesce(p.camera, '') || ' ' || p.taken_at), ?) > 0
      OR EXISTS (SELECT 1 FROM photo_tags t WHERE t.photo_id = p.id AND instr(t.tag, ?) > 0)
      OR EXISTS (SELECT 1 FROM photo_contents c WHERE c.photo_id = p.id AND instr(c.words, ?) > 0))))`);
    args.push(word, userId, word, word, ` ${contentWord(word)} `); // Whole words, or "car" would find every card.
  }
  return { sql: parts.join(" AND "), args };
}

/** Newest first, then those without a date. `before` starts the page at an earlier date, e.g. "2024-04", or "0" at the latter. */
export async function listPhotos(
  env: Env,
  userId: string,
  filter: Filter,
  opts: { cursor?: string; before?: string; limit?: number },
): Promise<Page<Photo>> {
  const limit = Math.min(Math.max(Math.trunc(opts.limit || 100), 1), 200);
  const { sql, args } = where(userId, filter);
  let page = "";
  if (opts.cursor) {
    const [takenAt = "", id = ""] = opts.cursor.split("_");
    page = " AND (p.taken_at, p.id) < (?, ?)";
    args.push(takenAt, id);
  } else if (opts.before) {
    page = " AND p.taken_at < ?";
    args.push(opts.before);
  }
  const { results } = await env.DB.prepare(
    `${SELECT} WHERE ${sql}${page} ORDER BY p.taken_at DESC, p.id DESC LIMIT ?`,
  )
    .bind(...args, limit + 1)
    .all<PhotoRow>();
  const rows = results.slice(0, limit);
  const last = rows.at(-1);
  return {
    photos: rows.map((row) => toPhoto(row, userId)),
    nextCursor: results.length > limit && last ? `${last.taken_at}_${last.id}` : null,
  };
}

export async function listMonths(env: Env, userId: string, filter: Filter): Promise<Month[]> {
  const { sql, args } = where(userId, filter);
  const { results } = await env.DB.prepare(
    `SELECT substr(p.taken_at, 1, 7) AS month, count(*) AS count FROM photos p WHERE ${sql} GROUP BY month ORDER BY month DESC`,
  )
    .bind(...args)
    .all<Month>();
  return results;
}

/** The earlier years that have photos from this date, latest first, each with its best cover. */
export async function listMemories(env: Env, userId: string, date: string): Promise<Memory[]> {
  const { sql, args } = where(userId, { onThisDay: date });
  // With a single max(), SQLite takes the other columns from the row that has it.
  const { results } = await env.DB.prepare(
    `SELECT substr(p.taken_at, 1, 4) AS year, count(*) AS count, p.id AS coverId, max(p.favorite || p.taken_at) AS best
     FROM photos p WHERE ${sql} GROUP BY year ORDER BY year DESC`,
  )
    .bind(...args)
    .all<Memory>();
  return results.map(({ year, count, coverId }) => ({ year, count, coverId }));
}

// ---- Places. Locations are the owner's alone: nothing here is reachable through a share link ----

export async function places(env: Env, userId: string): Promise<Omit<Places, "attribution">> {
  const { sql, args } = where(userId, {});
  const [found, unread] = await env.DB.batch<Record<string, number>>([
    env.DB.prepare(
      `SELECT count(*) AS located, min(p.lon) AS west, min(p.lat) AS south, max(p.lon) AS east, max(p.lat) AS north
       FROM photos p WHERE ${sql} AND p.lat IS NOT NULL`,
    ).bind(...args),
    env.DB.prepare(`SELECT count(*) AS n FROM photos p WHERE ${sql} AND p.lat IS NULL AND p.place_read = 0`).bind(...args),
  ]);
  const { located = 0, west, south, east, north } = found!.results[0]!;
  return { located, area: located ? ([west, south, east, north] as Area) : null, unread: unread!.results[0]!.n ?? 0 };
}

/** Photos in an area, gathered into the squares of a grid that has four to a tile's side, so a screen never has many. */
export async function listClusters(env: Env, userId: string, area: Area, zoom: number): Promise<Cluster[]> {
  const { sql, args } = where(userId, { area });
  const squares = 4 * 2 ** zoom; // A number of our own making, so it can be part of the statement.
  // The Web Mercator projection the tiles use, which ends at 85.05°.
  const { results } = await env.DB.prepare(
    `SELECT avg(p.lat) AS lat, avg(p.lon) AS lon, count(*) AS count, max(p.taken_at || ' ' || p.id) AS newest,
       min(p.lon) AS west, min(p.lat) AS south, max(p.lon) AS east, max(p.lat) AS north,
       CAST((p.lon + 180) / 360 * ${squares} AS INTEGER) AS x,
       CAST((0.5 - ln(tan(pi() / 4 + radians(max(-85.05, min(85.05, p.lat))) / 2)) / (2 * pi())) * ${squares} AS INTEGER) AS y
     FROM photos p WHERE ${sql} GROUP BY x, y ORDER BY count DESC LIMIT 1000`,
  )
    .bind(...args)
    .all<{ lat: number; lon: number; count: number; newest: string; west: number; south: number; east: number; north: number }>();
  return results.map(({ lat, lon, count, newest, west, south, east, north }) => ({
    lat, lon, count, coverId: newest.split(" ")[1]!, area: [west, south, east, north],
  }));
}

/** Photos whose files haven't been searched for a location, in a fixed order so that one that fails is passed over. */
export async function listPlaceUnread(env: Env, userId: string, after: string): Promise<Pick<Photo, "id" | "mime" | "size">[]> {
  const { sql, args } = where(userId, {});
  const { results } = await env.DB.prepare(
    `SELECT p.id, p.mime, p.size FROM photos p WHERE ${sql} AND p.lat IS NULL AND p.place_read = 0 AND p.id > ? ORDER BY p.id LIMIT 60`,
  )
    .bind(...args, after)
    .all<Pick<Photo, "id" | "mime" | "size">>();
  return results;
}

/** Notes what a file says about where it was taken. A location that is already known stays. */
export async function setPlace(env: Env, userId: string, id: string, place: { lat: number; lon: number } | null): Promise<boolean> {
  const { meta } = await env.DB.prepare(
    `UPDATE photos SET place_read = 1, lat = CASE WHEN lat IS NULL THEN ? ELSE lat END, lon = CASE WHEN lat IS NULL THEN ? ELSE lon END
     WHERE id = ? AND user_id = ? AND status = 'ready'`,
  )
    .bind(place?.lat ?? null, place?.lon ?? null, id, userId)
    .run();
  return meta.changes > 0;
}

export async function summary(env: Env, userId: string): Promise<Summary> {
  const contentWaiting = await countWaiting(env, userId);
  const [totals, tags] = await env.DB.batch([
    env.DB.prepare(
      `SELECT count(*) FILTER (WHERE deleted_at IS NULL) AS photos,
              count(*) FILTER (WHERE deleted_at IS NULL AND favorite = 1) AS favorites,
              count(*) FILTER (WHERE deleted_at IS NULL AND kind = 'video') AS videos,
              count(*) FILTER (WHERE deleted_at IS NOT NULL) AS trash,
              coalesce(sum(size), 0) AS bytes
       FROM photos WHERE user_id = ? AND status = 'ready'`,
    ).bind(userId),
    env.DB.prepare(
      `SELECT t.tag, count(*) AS count FROM photo_tags t JOIN photos p ON p.id = t.photo_id
       WHERE p.user_id = ? AND p.deleted_at IS NULL AND p.status = 'ready' GROUP BY t.tag ORDER BY count DESC, t.tag LIMIT 100`,
    ).bind(userId),
  ]);
  return {
    ...(totals!.results[0] as Omit<Summary, "tags" | "contentWaiting">),
    contentWaiting,
    tags: tags!.results as Summary["tags"],
  };
}

export async function getRow(env: Env, userId: string, id: string): Promise<PhotoRow | null> {
  return env.DB.prepare(`${SELECT} WHERE p.id = ? AND p.user_id = ?`).bind(id, userId).first<PhotoRow>();
}

export async function getPhoto(env: Env, userId: string, id: string): Promise<Photo | null> {
  const row = await getRow(env, userId, id);
  return row?.status === "ready" ? toPhoto(row, userId) : null;
}

/** Someone else's photo, while it is in an album this person can open. */
async function getOthersRow(env: Env, userId: string, id: string): Promise<PhotoRow | null> {
  return env.DB.prepare(
    `${SELECT} WHERE p.id = ? AND p.user_id <> ? AND p.status = 'ready' AND p.deleted_at IS NULL AND p.user_id IN ${ACTIVE}
     AND EXISTS (SELECT 1 FROM album_photos ap WHERE ap.photo_id = p.id AND ap.album_id IN ${OPEN_ALBUMS})`,
  )
    .bind(id, userId, userId, userId)
    .first<PhotoRow>();
}

/** A photo to look at: one's own, or what an album shows of someone else's. */
export async function viewPhoto(env: Env, userId: string, id: string): Promise<Photo | null> {
  const own = await getPhoto(env, userId, id);
  if (own) return own;
  const row = await getOthersRow(env, userId, id);
  return row && toPhoto(row, userId);
}

/** The row behind a file to show. Originals carry EXIF, including GPS, so they are only for the photo's owner. */
export async function getMediaRow(env: Env, userId: string, id: string, variant: Variant): Promise<PhotoRow | null> {
  return (await getRow(env, userId, id)) ?? (variant === "original" ? null : getOthersRow(env, userId, id));
}

/**
 * Reserves a row for an upload. Re-sending a file whose upload never finished
 * resumes the same row, and a finished one is reported as a duplicate.
 */
export async function reservePhoto(
  env: Env,
  userId: string,
  photo: NewPhoto,
): Promise<{ id: string; duplicate: boolean; trashed: boolean }> {
  const date = dating(photo);
  await env.DB.prepare(
    `INSERT INTO photos (id, user_id, hash, kind, filename, mime, size, width, height, duration, taken_at, created_at, lat, lon, camera, lens, exposure, date_known, date_from, file_time, place_read)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (user_id, hash) DO NOTHING`,
  )
    .bind(
      crypto.randomUUID(),
      userId,
      photo.hash,
      MIMES[photo.mime]!.kind,
      photo.filename,
      photo.mime,
      photo.size,
      photo.width,
      photo.height,
      photo.duration,
      date.taken_at,
      Date.now(),
      photo.lat,
      photo.lon,
      photo.camera,
      photo.lens,
      photo.exposure,
      date.date_known,
      date.date_from,
      date.file_time,
      Number(photo.placeRead ?? false),
    )
    .run();
  const row = await env.DB.prepare("SELECT id, status, deleted_at FROM photos WHERE user_id = ? AND hash = ?")
    .bind(userId, photo.hash)
    .first<Pick<PhotoRow, "id" | "status" | "deleted_at">>();
  if (!row) throw new Error("reserved row disappeared");
  return { id: row.id, duplicate: row.status === "ready", trashed: row.deleted_at !== null };
}

export async function listTwins(env: Env, userId: string, size: number): Promise<{ id: string; trashed: boolean }[]> {
  const { results } = await env.DB.prepare(
    `SELECT id, deleted_at FROM photos WHERE user_id = ? AND size = ? AND status = 'ready' AND hash NOT LIKE 'p:%' LIMIT 5`,
  )
    .bind(userId, Number.isFinite(size) ? size : 0)
    .all<Pick<PhotoRow, "id" | "deleted_at">>();
  return results.map((row) => ({ id: row.id, trashed: row.deleted_at !== null }));
}

/**
 * The ones among `hashes` whose original is in storage, whole, and not in the trash. Asks the bucket itself, because
 * an app deletes its own copy on the strength of this answer.
 */
export async function findStored(env: Env, userId: string, hashes: string[]): Promise<string[]> {
  const { results } = await env.DB.prepare(
    `SELECT * FROM photos WHERE user_id = ? AND status = 'ready' AND deleted_at IS NULL
     AND hash IN (SELECT value FROM json_each(?))`,
  )
    .bind(userId, JSON.stringify(hashes))
    .all<PhotoRow>();
  const found = await Promise.all(
    results.map(async (row) => {
      const original = await env.BUCKET.head(objectKey(row, "original"));
      return original?.size === row.size ? row.hash : null;
    }),
  );
  return found.filter((hash) => hash !== null);
}

/** Makes an upload visible, but only once every object it needs is really in R2. */
export async function commitPhoto(env: Env, row: PhotoRow): Promise<Photo | null> {
  const [original, preview, thumb] = await Promise.all([
    env.BUCKET.head(objectKey(row, "original")),
    env.BUCKET.head(objectKey(row, "preview")),
    env.BUCKET.head(objectKey(row, "thumb")),
  ]);
  if (!original || !preview || !thumb || original.size !== row.size) return null;
  await env.DB.batch([env.DB.prepare("UPDATE photos SET status = 'ready' WHERE id = ?").bind(row.id), queuePhoto(env, row)]);
  return getPhoto(env, row.user_id, row.id);
}

export async function updatePhoto(
  env: Env,
  userId: string,
  id: string,
  patch: { description?: string; takenAt?: string; favorite?: boolean; tags?: string[] },
): Promise<Photo | null> {
  const statements = [
    env.DB.prepare(
      `UPDATE photos SET description = coalesce(?1, description), taken_at = coalesce(?2, taken_at),
         date_known = CASE WHEN ?2 IS NULL THEN date_known ELSE 1 END, date_from = CASE WHEN ?2 IS NULL THEN date_from END,
         file_time = CASE WHEN ?2 IS NULL THEN file_time END, redated_at = CASE WHEN ?2 IS NULL THEN redated_at END,
         favorite = coalesce(?3, favorite) WHERE id = ?4 AND user_id = ?5`,
    ).bind(
      patch.description ?? null,
      patch.takenAt ?? null,
      patch.favorite === undefined ? null : Number(patch.favorite),
      id,
      userId,
    ),
  ];
  if (patch.tags) {
    statements.push(
      env.DB.prepare("DELETE FROM photo_tags WHERE photo_id IN (SELECT id FROM photos WHERE id = ? AND user_id = ?)").bind(id, userId),
      env.DB.prepare(
        `INSERT OR IGNORE INTO photo_tags (photo_id, tag)
         SELECT p.id, j.value FROM photos p, json_each(?) j WHERE p.id = ? AND p.user_id = ?`,
      ).bind(JSON.stringify(patch.tags), id, userId),
    );
  }
  await env.DB.batch(statements);
  return getPhoto(env, userId, id);
}

/** R2 goes first: if it fails the rows survive, so the delete can simply be retried. */
async function destroy(env: Env, rows: Pick<PhotoRow, "id" | "mime">[]): Promise<void> {
  if (rows.length === 0) return;
  await env.BUCKET.delete(rows.flatMap((row) => VARIANTS.map((v) => objectKey(row, v))));
  await env.DB.prepare("DELETE FROM photos WHERE id IN (SELECT value FROM json_each(?))")
    .bind(JSON.stringify(rows.map((r) => r.id)))
    .run();
}

/** False when it is about an album this person can't add to. Photos that aren't theirs to change are left alone. */
export async function bulk(env: Env, userId: string, ids: string[], op: BulkAction): Promise<boolean> {
  // One JSON parameter, because D1 allows at most 100 bound parameters.
  const list = JSON.stringify(ids);
  const run = (sql: string, ...args: unknown[]) => env.DB.prepare(sql).bind(...args).run();
  // Ids come from the client, so ownership is part of every condition.
  const MINE = "user_id = ? AND id IN (SELECT value FROM json_each(?))";
  switch (op.action) {
    case "favorite":
    case "unfavorite":
      await run(`UPDATE photos SET favorite = ? WHERE ${MINE}`, op.action === "favorite" ? 1 : 0, userId, list);
      return true;
    case "trash":
      await run(`UPDATE photos SET deleted_at = ? WHERE deleted_at IS NULL AND ${MINE}`, Date.now(), userId, list);
      return true;
    case "restore":
      await run(`UPDATE photos SET deleted_at = NULL WHERE ${MINE}`, userId, list);
      return true;
    case "tag":
      await run(`INSERT OR IGNORE INTO photo_tags (photo_id, tag) SELECT id, ? FROM photos WHERE ${MINE}`, op.tag, userId, list);
      return true;
    case "album-add":
      await run(
        `INSERT OR IGNORE INTO album_photos (album_id, photo_id)
         SELECT a.id, p.id FROM albums a JOIN photos p ON p.user_id = ?
         WHERE a.id = ? AND a.id IN ${OPEN_ALBUMS} AND p.id IN (SELECT value FROM json_each(?))`,
        userId,
        op.albumId,
        userId,
        userId,
        list,
      );
      return isOpen(env, userId, op.albumId);
    case "album-remove":
      // The album's owner can take out anything, a contributor only their own photos.
      await run(
        `DELETE FROM album_photos WHERE album_id = ? AND album_id IN ${OPEN_ALBUMS}
         AND photo_id IN (SELECT value FROM json_each(?))
         AND (EXISTS (SELECT 1 FROM albums a WHERE a.id = album_id AND a.user_id = ?)
           OR EXISTS (SELECT 1 FROM photos p WHERE p.id = photo_id AND p.user_id = ?))`,
        op.albumId,
        userId,
        userId,
        list,
        userId,
        userId,
      );
      return isOpen(env, userId, op.albumId);
    case "delete": {
      // Only what is already in the trash can be destroyed.
      const { results } = await env.DB.prepare(
        `SELECT id, mime FROM photos WHERE deleted_at IS NOT NULL AND ${MINE}`,
      )
        .bind(userId, list)
        .all<PhotoRow>();
      await destroy(env, results);
      return true;
    }
  }
}

async function isOpen(env: Env, userId: string, albumId: string): Promise<boolean> {
  return (await env.DB.prepare(`SELECT 1 FROM albums WHERE id = ? AND id IN ${OPEN_ALBUMS}`).bind(albumId, userId, userId).first()) !== null;
}

/** Daily cleanup: old trash, abandoned uploads, deleted people, expired sign-in data. Works in batches, and whatever is left waits for the next run. */
export async function purge(env: Env, now = Date.now()): Promise<number> {
  let total = 0;
  for (let i = 0; i < 10; i++) {
    const { results } = await env.DB.prepare(
      `SELECT id, mime FROM photos
       WHERE deleted_at < ? OR (status = 'uploading' AND created_at < ?)
         OR user_id IN (SELECT id FROM users WHERE status = 'deleted') LIMIT ?`,
    )
      .bind(now - TRASH_DAYS * DAY, now - 2 * DAY, MAX_BULK)
      .all<PhotoRow>();
    await destroy(env, results);
    total += results.length;
    if (results.length < MAX_BULK) break;
  }
  await env.DB.batch([
    env.DB.prepare("DELETE FROM sessions WHERE expires_at < ?").bind(now),
    env.DB.prepare("DELETE FROM password_sessions WHERE expires_at < ?").bind(now),
    env.DB.prepare("DELETE FROM password_attempts WHERE last_at < ?").bind(now - DAY),
    env.DB.prepare("DELETE FROM invites WHERE expires_at < ?").bind(now),
    env.DB.prepare("DELETE FROM album_invites WHERE expires_at < ?").bind(now),
    env.DB.prepare("DELETE FROM challenges WHERE expires_at < ?").bind(now),
    // A deleted person's row outlives their last file, so an interrupted purge still knows whose files to erase.
    env.DB.prepare(
      `DELETE FROM albums WHERE user_id IN (SELECT id FROM users WHERE status = 'deleted')`,
    ),
    env.DB.prepare(
      `DELETE FROM users WHERE status = 'deleted' AND NOT EXISTS (SELECT 1 FROM photos WHERE user_id = users.id)`,
    ),
  ]);
  return total;
}

const ALBUM_PHOTOS = `FROM album_photos ap JOIN photos p ON p.id = ap.photo_id
  WHERE ap.album_id = a.id AND p.deleted_at IS NULL AND p.status = 'ready' AND p.user_id IN ${ACTIVE}`;

type AlbumRow = Pick<Album, "id" | "title" | "shareToken" | "count" | "coverId" | "contributors"> & { userId: string; ownerName: string };

const ALBUMS = `SELECT a.id, a.title, a.share_token AS shareToken, a.user_id AS userId,
  (SELECT name FROM users u WHERE u.id = a.user_id) AS ownerName,
  (SELECT count(*) FROM album_members m JOIN users u ON u.id = m.user_id WHERE m.album_id = a.id AND u.status <> 'deleted') AS contributors,
  (SELECT count(*) ${ALBUM_PHOTOS}) AS count,
  (SELECT p.id ${ALBUM_PHOTOS} ORDER BY (p.favorite = 1 AND p.user_id = a.user_id) DESC, p.taken_at DESC LIMIT 1) AS coverId
  FROM albums a`;

function toAlbum({ userId: ownerId, ownerName, shareToken, ...row }: AlbumRow, userId: string): Album {
  const mine = ownerId === userId;
  return { ...row, shareToken: mine ? shareToken : null, viaLink: shareToken !== null, owner: mine ? null : ownerName };
}

export async function listAlbums(env: Env, userId: string): Promise<Album[]> {
  const { results } = await env.DB.prepare(`${ALBUMS} WHERE a.id IN ${OPEN_ALBUMS} ORDER BY a.created_at DESC`)
    .bind(userId, userId)
    .all<AlbumRow>();
  return results.map((row) => toAlbum(row, userId));
}

export async function getAlbum(env: Env, userId: string, id: string): Promise<Album | null> {
  const row = await env.DB.prepare(`${ALBUMS} WHERE a.id = ? AND a.id IN ${OPEN_ALBUMS}`).bind(id, userId, userId).first<AlbumRow>();
  return row && toAlbum(row, userId);
}

const ACTIVE_OWNER = `a.user_id IN ${ACTIVE}`;

export async function getSharedAlbum(env: Env, token: string): Promise<Pick<AlbumRow, "id" | "userId" | "title" | "count"> | null> {
  return env.DB.prepare(`${ALBUMS} WHERE a.share_token = ? AND ${ACTIVE_OWNER}`).bind(token).first<AlbumRow>();
}

export async function createAlbum(env: Env, userId: string, title: string): Promise<Album> {
  const id = crypto.randomUUID();
  await env.DB.prepare("INSERT INTO albums (id, user_id, title, created_at) VALUES (?, ?, ?, ?)").bind(id, userId, title, Date.now()).run();
  return { id, title, shareToken: null, viaLink: false, count: 0, coverId: null, owner: null, contributors: 0 };
}

export async function renameAlbum(env: Env, userId: string, id: string, title: string): Promise<void> {
  await env.DB.prepare("UPDATE albums SET title = ? WHERE id = ? AND user_id = ?").bind(title, id, userId).run();
}

export async function deleteAlbum(env: Env, userId: string, id: string): Promise<void> {
  await env.DB.prepare("DELETE FROM albums WHERE id = ? AND user_id = ?").bind(id, userId).run();
}

export async function setSharing(env: Env, userId: string, id: string, on: boolean): Promise<void> {
  const token = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, "0")).join("");
  await env.DB.prepare(
    on
      ? "UPDATE albums SET share_token = coalesce(share_token, ?1) WHERE id = ?2 AND user_id = ?3"
      : "UPDATE albums SET share_token = NULL WHERE ?1 IS NOT NULL AND id = ?2 AND user_id = ?3",
  )
    .bind(token, id, userId)
    .run();
}

export function toShared(photo: SharedPhoto): SharedPhoto {
  const { id, kind, width, height, takenAt, dateFrom, description } = photo;
  return { id, kind, width, height, takenAt, dateFrom: dateFrom === "none" ? dateFrom : undefined, description };
}

/** The photo, if this share link currently includes it. */
export async function getSharedRow(env: Env, token: string, photoId: string): Promise<PhotoRow | null> {
  return env.DB.prepare(
    `SELECT p.* FROM albums a JOIN album_photos ap ON ap.album_id = a.id JOIN photos p ON p.id = ap.photo_id
     WHERE a.share_token = ? AND ${ACTIVE_OWNER} AND p.id = ? AND p.deleted_at IS NULL AND p.status = 'ready'
       AND p.user_id IN ${ACTIVE}`,
  )
    .bind(token, photoId)
    .first<PhotoRow>();
}
