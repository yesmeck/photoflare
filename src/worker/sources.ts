/**
 * Where files can be imported from. A source only ever gets listed and read: this interface has no way to change one, and
 * nothing else in the app touches a source. Whatever the Worker can read it can also copy, so `copyOriginal` works for all.
 */
import { HTTPException } from "hono/http-exception";
import { MIMES, PART_SIZE, type SourceFile, type SourceInfo, type SourcePage, type Sources } from "../shared";
import { objectKey, type PhotoRow } from "./library";
import { parseRange } from "./media";
import * as s3 from "./s3";

type FileRef = Pick<SourceFile, "id" | "version">;
type Range = { offset: number; length: number };
type FileTime = Pick<SourceFile, "modified" | "ownTime">;

export interface ImportSource {
  /** One page of a folder ("" is everything): with `deep` the files at any depth, otherwise what is directly in it. */
  list(options: { folder: string; deep: boolean; next?: string }): Promise<SourcePage>;
  find(id: string): Promise<SourceFile | null>;
  /** Null when the file is gone or has another version by now. `size` is that of the whole file. */
  read(file: FileRef, range?: Range): Promise<(FileTime & { body: ReadableStream; size: number }) | null>;
}

const PAGE = 500;

/** The file's own time, if the tool that copied it kept that, in seconds like rclone. Otherwise when it was uploaded. */
function timeOf(uploaded: number, mtime: string | undefined): FileTime {
  const own = Number(mtime) * 1000;
  const ownTime = own > 0 && own < Date.now() + 86_400_000;
  return { modified: Math.trunc(ownTime ? own : uploaded), ownTime };
}

/** Some tools make empty objects like "2024/" to stand for folders. */
const isFile = ({ key, size }: { key: string; size: number }) => !(key.endsWith("/") && size === 0);

// ---- One R2 bucket, bound to the Worker when it is deployed ----

/** The binding could also write; this is all the code gets to see of it. */
type ReadOnlyBucket = Pick<R2Bucket, "list" | "head" | "get">;

function boundBucket(bucket: ReadOnlyBucket): ImportSource {
  const toFile = (object: R2Object): SourceFile => ({
    id: object.key,
    version: object.etag,
    path: object.key,
    size: object.size,
    ...timeOf(object.uploaded.getTime(), object.customMetadata?.mtime),
    type: object.httpMetadata?.contentType ?? "",
  });
  return {
    async list({ folder, deep, next }) {
      const options: R2ListOptions = { prefix: folder, limit: PAGE, include: ["httpMetadata", "customMetadata"] };
      // In depth the last name is the place to go on, because it stays good for as long as an import is paused.
      let page = await bucket.list(deep ? { ...options, startAfter: next } : { ...options, delimiter: "/", cursor: next });
      while (deep && page.truncated && !page.objects.length) page = await bucket.list({ ...options, cursor: page.cursor });
      const last = page.objects.at(-1)?.key;
      return {
        folders: page.delimitedPrefixes,
        files: page.objects.filter(isFile).map(toFile),
        next: !page.truncated ? null : deep ? (last ?? null) : page.cursor,
      };
    },
    async find(id) {
      const object = await bucket.head(id);
      return object && toFile(object);
    },
    async read({ id, version }, range) {
      const object = await bucket.get(id, { range, onlyIf: { etagMatches: version } });
      return object && "body" in object ? { body: object.body, size: object.size, ...timeOf(object.uploaded.getTime(), object.customMetadata?.mtime) } : null;
    },
  };
}

// ---- Any R2 bucket of the account, with a key that can only read ----

/** Fewer, because reading this kind of listing takes the Worker's own time, and the free plan allows 10 ms of it. */
const KEY_PAGE = 250;

function keyBucket(key: s3.Key, bucket: s3.Bucket): ImportSource {
  return {
    async list({ folder, deep, next }) {
      const options = { prefix: folder, limit: KEY_PAGE };
      let page = await s3.listObjects(key, bucket, deep ? { ...options, after: next } : { ...options, delimiter: "/", cursor: next });
      while (deep && page.cursor && !page.objects.length) page = await s3.listObjects(key, bucket, { ...options, cursor: page.cursor });
      return {
        folders: page.folders,
        // This kind of listing leaves out the type and the file's own time. Both come with the file itself.
        files: page.objects.filter(isFile).map(({ key: id, version, size, uploaded }) => ({ id, version, path: id, size, ...timeOf(uploaded, undefined), type: null })),
        next: !page.cursor ? null : deep ? (page.objects.at(-1)?.key ?? null) : page.cursor,
      };
    },
    async find(id) {
      const found = await s3.headObject(key, bucket, id);
      return found && { id, version: found.version, path: id, size: found.size, ...timeOf(found.uploaded, found.mtime), type: found.type };
    },
    async read(file, range) {
      const found = await s3.getObject(key, bucket, file, range);
      return found && { body: found.body, size: found.size, ...timeOf(found.uploaded, found.mtime) };
    },
  };
}

const idOf = ({ jurisdiction, name }: s3.Bucket) => `bucket:${jurisdiction}:${name}`;

function bucketOf(id: string): s3.Bucket | null {
  const [kind, jurisdiction, name, ...rest] = id.split(":");
  if (kind !== "bucket" || rest.length || !name || !s3.isBucketName(name)) return null;
  const known = s3.JURISDICTIONS.find((j) => j === jurisdiction);
  return known ? { jurisdiction: known, name } : null;
}

/** Buckets that were found not to be the library's own, which can't change while this copy of the Worker runs. */
const others = new Set<string>();

/**
 * Whether a bucket is the one this library keeps its files in. The Worker isn't told that one's name, so it looks for one
 * of its files there: the same name, contents and time of arrival. An empty library has nothing to find, or to import.
 */
async function isOwn(env: Env, key: s3.Key, bucket: s3.Bucket): Promise<boolean> {
  const id = `${key.account}:${idOf(bucket)}`;
  if (others.has(id)) return false;
  const [mine] = (await env.BUCKET.list({ limit: 1 })).objects;
  if (!mine) return false;
  const found = await s3.headObject(key, bucket, mine.key);
  // Headers give the time in whole seconds.
  if (found?.version === mine.etag && Math.abs(found.uploaded - mine.uploaded.getTime()) < 1000) return true;
  // It may have been deleted between the two looks.
  if (await env.BUCKET.head(mine.key)) others.add(id);
  return false;
}

// ---- Which ones there are ----

/** Not in `Env`, because most installs don't have it. */
const importBucket = (env: Env) => (env as { IMPORT_BUCKET?: ReadOnlyBucket }).IMPORT_BUCKET;

/** On the free plan a request may ask others for 50 things. The rest of the buckets are checked when they are opened. */
const MAX_CHECKED = 40;

export async function listSources(env: Env): Promise<Sources> {
  // "r2" has been its id from the start, and imports that are under way go by it.
  const sources: SourceInfo[] = importBucket(env) ? [{ id: "r2", name: "Connected bucket", kind: "bound", jurisdiction: null }] : [];
  try {
    const key = s3.importKey(env);
    if (!key) return { sources, byKey: false, problem: null };
    const answers = await Promise.allSettled(s3.JURISDICTIONS.map((jurisdiction) => s3.listBuckets(key, jurisdiction)));
    if (answers[0]!.status === "rejected") throw answers[0]!.reason;
    const buckets = answers.flatMap((answer) => (answer.status === "fulfilled" ? answer.value : []));
    // Not every account may look into every jurisdiction, and that is no problem. Not getting an answer is.
    const unsure = answers.some((answer) => answer.status === "rejected" && (!(answer.reason instanceof HTTPException) || answer.reason.status >= 500));
    const own = await Promise.all(buckets.slice(0, MAX_CHECKED).map((bucket) => isOwn(env, key, bucket).catch(() => false)));
    for (const [i, bucket] of buckets.entries()) {
      if (own[i]) continue;
      sources.push({ id: idOf(bucket), name: bucket.name, kind: "bucket", jurisdiction: bucket.jurisdiction === "default" ? null : bucket.jurisdiction });
    }
    return { sources, byKey: true, problem: unsure ? "Some buckets may be missing, because R2 didn’t answer. Reload the page to try again." : null };
  } catch (err) {
    // The bound bucket works without the key.
    if (err instanceof HTTPException) return { sources, byKey: true, problem: err.message };
    throw err;
  }
}

export async function openSource(env: Env, id: string): Promise<ImportSource> {
  const bound = importBucket(env);
  if (id === "r2" && bound) return boundBucket(bound);
  const bucket = bucketOf(id);
  const key = bucket && s3.importKey(env);
  if (!key) throw new HTTPException(404, { message: "Nothing to import from is set up here. The README says how, under Importing." });
  if (await isOwn(env, key, bucket)) throw new HTTPException(400, { message: "This is the bucket the library itself is stored in" });
  return keyBucket(key, bucket);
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
  headers.set("x-file-time", String(found.modified));
  headers.set("x-file-time-own", found.ownTime ? "1" : "0");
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
