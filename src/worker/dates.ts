/** Corrects the dates of photos from before `date_from` was kept, when their owner asks for it. */
import { nameDate } from "../name-date";
import type { DateChange, DateChanges, DateCounts, NewPhoto } from "../shared";
import type { PhotoRow } from "./library";

type Dating = Pick<PhotoRow, "taken_at" | "date_known" | "date_from" | "file_time">;

/** Decided here rather than in the browser, so that apps that know nothing about it follow the same rules. */
export function dating(photo: Pick<NewPhoto, "filename" | "takenAt" | "dateKnown" | "onlyStored">): Dating {
  if (photo.dateKnown !== false) return { taken_at: photo.takenAt, date_known: photo.dateKnown == null ? null : 1, date_from: null, file_time: null };
  const named = nameDate(photo.filename);
  if (named) return { taken_at: named, date_known: 0, date_from: "name", file_time: photo.takenAt };
  if (photo.onlyStored) return { taken_at: "", date_known: 0, date_from: "none", file_time: photo.takenAt };
  return { taken_at: photo.takenAt, date_known: 0, date_from: "file", file_time: null };
}

/**
 * The date is neither the camera's nor set by a person, and nobody has decided about it yet. The index has to be named, or
 * SQLite goes through all of someone's photos to find these.
 */
const UNSURE = "photos INDEXED BY photos_unsure_date WHERE user_id = ? AND date_known = 0 AND date_from IS NULL AND status = 'ready' AND deleted_at IS NULL";
const REDATED = "photos INDEXED BY photos_redated WHERE user_id = ? AND redated_at IS NOT NULL";
const PAGE = 500;

export async function count(env: Env, userId: string): Promise<DateCounts> {
  const [unsure, redated] = await env.DB.batch<{ n: number }>([
    env.DB.prepare(`SELECT count(*) AS n FROM ${UNSURE}`).bind(userId),
    env.DB.prepare(`SELECT count(*) AS n FROM ${REDATED}`).bind(userId),
  ]);
  return { unsure: unsure!.results[0]!.n, redated: redated!.results[0]!.n };
}

/** What would change, without changing it. */
export async function preview(env: Env, userId: string, after: string): Promise<DateChanges> {
  const { results } = await env.DB.prepare(`SELECT id, filename, taken_at FROM ${UNSURE} AND id > ? ORDER BY id LIMIT ?`)
    .bind(userId, after, PAGE)
    .all<Pick<PhotoRow, "id" | "filename" | "taken_at">>();
  return {
    changes: results.map(({ id, filename, taken_at }) => ({ id, filename, from: taken_at, to: nameDate(filename) })),
    next: results.length === PAGE ? results.at(-1)!.id : null,
  };
}

/** Makes exactly these changes. A photo that is no longer as it was shown is passed over. */
export async function apply(env: Env, userId: string, asked: Pick<DateChange, "id" | "from" | "to">[]): Promise<{ changed: number }> {
  const { results: files } = await env.DB.prepare(`SELECT id, filename FROM photos WHERE +user_id = ? AND id IN (SELECT value ->> '$.id' FROM json_each(?))`)
    .bind(userId, JSON.stringify(asked))
    .all<Pick<PhotoRow, "id" | "filename">>();
  const names = new Map(files.map(({ id, filename }) => [id, filename]));
  const agreed = asked.filter(({ id, to }) => names.has(id) && nameDate(names.get(id)!) === to);
  const { results } = await env.DB.prepare(
    `UPDATE photos SET file_time = taken_at, taken_at = coalesce(c.value ->> '$.to', ''),
       date_from = CASE WHEN c.value ->> '$.to' IS NULL THEN 'none' ELSE 'name' END, redated_at = ?
     FROM json_each(?) c
     WHERE photos.id = c.value ->> '$.id' AND photos.taken_at = c.value ->> '$.from' AND +photos.user_id = ?
       AND photos.date_known = 0 AND photos.date_from IS NULL AND photos.status = 'ready' AND photos.deleted_at IS NULL
     RETURNING id`,
  )
    .bind(Date.now(), JSON.stringify(agreed), userId)
    .all();
  return { changed: results.length };
}

/** Puts back what `apply` changed, some at a time. Dates that were set by hand since then stay. */
export async function undo(env: Env, userId: string): Promise<{ left: number }> {
  await env.DB.prepare(
    `UPDATE photos SET taken_at = file_time, file_time = NULL, date_from = NULL, redated_at = NULL
     WHERE id IN (SELECT id FROM ${REDATED} LIMIT ?)`,
  )
    .bind(userId, PAGE)
    .run();
  return { left: (await count(env, userId)).redated };
}
