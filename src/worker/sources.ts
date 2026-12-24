/**
 * Where files can be imported from. A source only ever gets listed and read: this interface has no way to change one, and
 * nothing else in the app touches a source. Whatever the Worker can read it can also copy, so `copyOriginal` works for all.
 */
import { HTTPException } from "hono/http-exception";
import { MIMES, PART_SIZE, type SourceFile, type SourceInfo, type SourcePage, type SourceType } from "../shared";
import { objectKey, type PhotoRow } from "./library";
import { parseRange } from "./media";

type FileRef = Pick<SourceFile, "id" | "version">;
type Range = { offset: number; length: number };

export interface ImportSource {
  /** One page of a folder ("" is everything): with `deep` the files at any depth, otherwise what is directly in it. */
  list(options: { folder: string; deep: boolean; next?: string }): Promise<SourcePage>;
  find(id: string): Promise<SourceFile | null>;
  /** Null when the file is gone or has another version by now. `size` is that of the whole file. */
  read(file: FileRef, range?: Range): Promise<{ body: ReadableStream; size: number } | null>;
}

// ---- Another R2 bucket of the same account ----

/** The binding could also write; this is all the code gets to see of it. */
type ReadOnlyBucket = Pick<R2Bucket, "list" | "head" | "get">;

const PAGE = 500;

function r2Source(bucket: ReadOnlyBucket): ImportSource {
  const toFile = (object: R2Object): SourceFile => {
    // rclone and tools like it keep the file's own time here, in seconds.
    const own = Number(object.customMetadata?.mtime) * 1000;
    const ownTime = own > 0 && own < Date.now() + 86_400_000;
    return {
      id: object.key,
      version: object.etag,
      path: object.key,
      size: object.size,
      modified: Math.trunc(ownTime ? own : object.uploaded.getTime()),
      ownTime,
      type: object.httpMetadata?.contentType ?? "",
    };
  };
  return {
    async list({ folder, deep, next }) {
      const options: R2ListOptions = { prefix: folder, limit: PAGE, include: ["httpMetadata", "customMetadata"] };
      // In depth the last name is the place to go on, because it stays good for as long as an import is paused.
      let page = await bucket.list(deep ? { ...options, startAfter: next } : { ...options, delimiter: "/", cursor: next });
      while (deep && page.truncated && !page.objects.length) page = await bucket.list({ ...options, cursor: page.cursor });
      const last = page.objects.at(-1)?.key;
      return {
        folders: page.delimitedPrefixes,
        // Some tools make empty objects like "2024/" to stand for folders.
        files: page.objects.filter((object) => !(object.key.endsWith("/") && object.size === 0)).map(toFile),
        next: !page.truncated ? null : deep ? (last ?? null) : page.cursor,
      };
    },
    async find(id) {
      const object = await bucket.head(id);
      return object && toFile(object);
    },
    async read({ id, version }, range) {
      const object = await bucket.get(id, { range, onlyIf: { etagMatches: version } });
      return object && "body" in object ? { body: object.body, size: object.size } : null;
    },
  };
}

// ---- Which ones there are ----

/** Not in `Env`, because most installs don't have it. */
const importBucket = (env: Env) => (env as { IMPORT_BUCKET?: ReadOnlyBucket }).IMPORT_BUCKET;

export const listSources = (env: Env): SourceInfo[] => (importBucket(env) ? [{ type: "r2", name: "R2 bucket" }] : []);

export function openSource(env: Env, type: string): ImportSource {
  const bucket = importBucket(env);
  if ((type as SourceType) === "r2" && bucket) return r2Source(bucket);
  throw new HTTPException(404, { message: "Nothing to import from is set up here. The README says how, under Importing." });
}

// ---- Reading and copying, the same for all ----

const changed = (): never => {
  throw new HTTPException(409, { message: "This file was changed or removed while it was being imported" });
};

export async function serveFile(source: ImportSource, request: Request): Promise<Response> {
  const query = new URL(request.url).searchParams;
  const file = { id: query.get("id") ?? "", version: query.get("version") ?? "" };
  const type = query.get("type") ?? "";
  const headers = new Headers({
    // Never what the source says, so nothing in it can run as a page of this site.
    "content-type": Object.hasOwn(MIMES, type) ? type : "application/octet-stream",
    "content-security-policy": "default-src 'none'; sandbox",
    "x-content-type-options": "nosniff",
    "accept-ranges": "bytes",
    "cache-control": "no-store",
  });
  let range: ReturnType<typeof parseRange> = null;
  if (request.headers.has("range")) {
    const size = (await source.find(file.id))?.size ?? changed();
    range = parseRange(request.headers.get("range"), size);
    if (range === "invalid") return new Response(null, { status: 416, headers: { "content-range": `bytes */${size}` } });
  }
  const found = (await source.read(file, range ?? undefined)) ?? changed();
  headers.set("content-length", String(range?.length ?? found.size));
  if (range) headers.set("content-range", `bytes ${range.offset}-${range.offset + range.length - 1}/${found.size}`);
  return new Response(found.body, { status: range ? 206 : 200, headers });
}

/** Copies a file, or one part of a large one, to where the upload of `row` expects its original. */
export async function copyOriginal(
  env: Env,
  source: ImportSource,
  row: PhotoRow,
  { part, ...file }: FileRef & { part: { number: number; uploadId: string } | null },
): Promise<unknown> {
  const key = objectKey(row, "original");
  if (!part) {
    if (row.size > PART_SIZE) throw new HTTPException(413, { message: "Copy large files in parts" });
    const found = (await source.read(file)) ?? changed();
    if (found.size !== row.size) changed();
    // With a real SHA-256, R2 itself rejects anything but the file the browser prepared.
    const sha256 = row.hash.startsWith("p:") ? undefined : row.hash;
    await env.BUCKET.put(key, found.body, { httpMetadata: { contentType: row.mime }, sha256 });
    return { ok: true };
  }
  const offset = (part.number - 1) * PART_SIZE;
  if (offset >= row.size) throw new HTTPException(400, { message: "Malformed part" });
  const found = (await source.read(file, { offset, length: Math.min(PART_SIZE, row.size - offset) })) ?? changed();
  if (found.size !== row.size) changed();
  return env.BUCKET.resumeMultipartUpload(key, part.uploadId).uploadPart(part.number, found.body);
}
