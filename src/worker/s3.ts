/**
 * Looks into any bucket of the account through R2's S3-compatible API, with a key that can only read. `ask` is the one
 * place that signs anything: it knows two methods, GET and HEAD, and builds the address itself, always at this
 * account's R2. The key is kept in secrets. It must not get into an answer, an error or a log.
 */
import { AwsV4Signer } from "aws4fetch";
import { HTTPException } from "hono/http-exception";
import type { SourceFile } from "../shared";

/** Buckets made for a jurisdiction are only found at an address of their own. */
export const JURISDICTIONS = ["default", "eu", "us", "fedramp"] as const;
export type Jurisdiction = (typeof JURISDICTIONS)[number];
export interface Bucket {
  jurisdiction: Jurisdiction;
  name: string;
}

/** Set with `wrangler secret put`, so they are neither in the repository nor in the generated `Env`. */
interface Secrets {
  R2_IMPORT_ACCOUNT_ID?: string;
  R2_IMPORT_ACCESS_KEY_ID?: string;
  R2_IMPORT_SECRET_ACCESS_KEY?: string;
}
export interface Key {
  account: string;
  id: string;
  secret: string;
}

const NAMES = ["R2_IMPORT_ACCOUNT_ID", "R2_IMPORT_ACCESS_KEY_ID", "R2_IMPORT_SECRET_ACCESS_KEY"] as const;

/** Null when none is set up. Half a key is a mistake worth pointing out. */
export function importKey(env: Env): Key | null {
  const secrets = env as Secrets;
  const [account, id, secret] = NAMES.map((name) => secrets[name]?.trim() ?? "") as [string, string, string];
  if (!account && !id && !secret) return null;
  const missing = NAMES.filter((name) => !secrets[name]?.trim());
  if (missing.length) return refuse(`The import key isn’t complete: ${missing.join(" and ")} must be set too.`);
  if (!/^[0-9a-f]{32}$/i.test(account)) return refuse("R2_IMPORT_ACCOUNT_ID isn’t an account ID. It has 32 characters, 0–9 and a–f.");
  // Also keeps line breaks out of the header it goes into.
  if (!/^[0-9a-z]{16,128}$/i.test(id)) return refuse("R2_IMPORT_ACCESS_KEY_ID isn’t an Access Key ID.");
  return { account: account.toLowerCase(), id, secret };
}

// 403, not 401: that would mean that the person has to sign in again.
const refuse = (message: string): never => {
  throw new HTTPException(403, { message });
};

const encode = (text: string) => encodeURIComponent(text).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

interface Question {
  method: "GET" | "HEAD";
  jurisdiction: Jurisdiction;
  /** Without one, the question is about the account. */
  bucket?: string;
  file?: string;
  query?: Record<string, string>;
  headers?: Record<string, string>;
}

/** The answer, or null when there is no such file or it has another version by now. */
async function ask(key: Key, { method, jurisdiction, bucket, file, query = {}, headers = {} }: Question): Promise<Response | null> {
  if (method !== "GET" && method !== "HEAD") throw new Error("Only reading is allowed");
  if (file === "") return null; // It would ask about the bucket.
  const host = `${key.account}${jurisdiction === "default" ? "" : `.${jurisdiction}`}.r2.cloudflarestorage.com`;
  const path = `/${[bucket, ...(file === undefined ? [] : file.split("/"))].filter((part) => part !== undefined).map(encode).join("/")}`;
  const search = Object.entries(query).map(([name, value]) => `${name}=${encode(value)}`).join("&");
  const url = new URL(`https://${host}${path}${search && `?${search}`}`);
  // A name with ".." in it would lead out of the bucket.
  if (url.host !== host || url.pathname !== path) {
    throw new HTTPException(400, { message: "Files with “.” or “..” as a part of their path can’t be read" });
  }
  const signed = await new AwsV4Signer({ method, url: url.href, accessKeyId: key.id, secretAccessKey: key.secret, service: "s3", region: "auto" }).sign();
  // Not part of the signature, because Cloudflare may change some of them on the way.
  for (const [name, value] of Object.entries({ "accept-encoding": "identity", ...headers })) signed.headers.set(name, value);
  let res: Response;
  try {
    res = await fetch(signed.url.href, { method, headers: signed.headers, redirect: "manual" });
  } catch {
    throw new HTTPException(502, { message: "R2 can’t be reached right now" });
  }
  if (res.ok) return res;
  return fail(res, file !== undefined);
}

/** What went wrong, in words. What R2 said is left out but for its code, because it can repeat the key's ID. */
async function fail(res: Response, aboutFile: boolean): Promise<null> {
  const code = /<Code>(\w{1,60})<\/Code>/.exec((await res.text().catch(() => "")).slice(0, 4000))?.[1] ?? "";
  const { status } = res;
  if (status === 404 && code !== "NoSuchBucket" && aboutFile) return null;
  if (status === 412) return null;
  if (status === 404) throw new HTTPException(404, { message: "This bucket isn’t there any more" });
  const said = code ? ` (R2 says: ${code})` : "";
  if (code === "AccessDenied") return refuse(`The import key isn’t allowed to do this. It needs the permission “Admin Read only”${said}.`);
  if (status === 401 || status === 403 || (status === 400 && !aboutFile)) {
    return refuse(`Cloudflare doesn’t accept the import key. It may have expired, been deleted, or not been saved whole${said}.`);
  }
  if (status === 429 || status >= 500) throw new HTTPException(503, { message: `R2 can’t answer right now${said}` });
  throw new HTTPException(502, { message: `R2 answered in an unexpected way: ${status}${said}` });
}

// ---- Reading the answers ----

const ENTITIES: Record<string, string> = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" };
const plain = (text: string) =>
  text.replace(/&(?:#x([0-9a-f]+)|#(\d+)|(\w+));/gi, (all, hex?: string, dec?: string, name?: string) =>
    name ? (ENTITIES[name] ?? all) : String.fromCodePoint(hex ? parseInt(hex, 16) : Number(dec)));
/** What is inside each element of this name. Plain searching, because a full page has to fit in the free plan's 10 ms. */
function all(xml: string, tag: string): string[] {
  const [open, close] = [`<${tag}>`, `</${tag}>`];
  const found: string[] = [];
  for (let at = xml.indexOf(open); at !== -1; at = xml.indexOf(open, at)) {
    const end = xml.indexOf(close, at);
    if (end === -1) break;
    found.push(xml.slice(at + open.length, end));
    at = end;
  }
  return found;
}
function one(xml: string, tag: string): string {
  const at = xml.indexOf(`<${tag}>`);
  return at === -1 ? "" : plain(xml.slice(at + tag.length + 2, xml.indexOf(`</${tag}>`, at)));
}
const version = (etag: string) => etag.replace(/^W\//, "").replaceAll('"', "");

export async function listBuckets(key: Key, jurisdiction: Jurisdiction): Promise<Bucket[]> {
  const res = await ask(key, { method: "GET", jurisdiction });
  return all(await res!.text(), "Bucket").map((xml) => ({ jurisdiction, name: one(xml, "Name") })).filter((bucket) => isBucketName(bucket.name));
}

export const isBucketName = (name: string) => /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(name);

export interface Listed {
  key: string;
  version: string;
  size: number;
  uploaded: number;
}

export async function listObjects(
  key: Key,
  { jurisdiction, name }: Bucket,
  options: { prefix: string; limit: number; after?: string; delimiter?: string; cursor?: string },
): Promise<{ folders: string[]; objects: Listed[]; cursor: string | null }> {
  const query: Record<string, string> = { "list-type": "2", "max-keys": String(options.limit) };
  if (options.prefix) query.prefix = options.prefix;
  if (options.delimiter) query.delimiter = options.delimiter;
  if (options.cursor) query["continuation-token"] = options.cursor;
  else if (options.after) query["start-after"] = options.after;
  const res = await ask(key, { method: "GET", jurisdiction, bucket: name, query });
  const xml = await res!.text();
  return {
    folders: all(xml, "CommonPrefixes").map((part) => one(part, "Prefix")),
    objects: all(xml, "Contents").map((part) => ({
      key: one(part, "Key"), version: version(one(part, "ETag")), size: Number(one(part, "Size")), uploaded: Date.parse(one(part, "LastModified")),
    })),
    cursor: one(xml, "IsTruncated") === "true" ? one(xml, "NextContinuationToken") : null,
  };
}

/** What the headers say about a file. `mtime` is where rclone and tools like it keep the file's own time. */
const described = (res: Response) => ({
  version: version(res.headers.get("etag") ?? ""),
  uploaded: Date.parse(res.headers.get("last-modified") ?? ""),
  mtime: res.headers.get("x-amz-meta-mtime") ?? undefined,
  type: res.headers.get("content-type") ?? "",
});

const sizeOf = (text: string | null | undefined): number => {
  if (!text || !/^\d+$/.test(text)) throw new HTTPException(502, { message: "R2 didn’t say how large the file is" });
  return Number(text);
};

export async function headObject(key: Key, { jurisdiction, name }: Bucket, file: string) {
  const res = await ask(key, { method: "HEAD", jurisdiction, bucket: name, file });
  return res && { ...described(res), size: sizeOf(res.headers.get("content-length")) };
}

/** `size` is that of the whole file. */
export async function getObject(key: Key, { jurisdiction, name }: Bucket, file: Pick<SourceFile, "id" | "version">, range?: { offset: number; length: number }) {
  const headers: Record<string, string> = { "if-match": `"${file.version}"` };
  if (range) headers.range = `bytes=${range.offset}-${range.offset + range.length - 1}`;
  const res = await ask(key, { method: "GET", jurisdiction, bucket: name, file: file.id, headers });
  if (!res) return null;
  const size = sizeOf(range ? /^bytes \d+-\d+\/(\d+)$/.exec(res.headers.get("content-range") ?? "")?.[1] : res.headers.get("content-length"));
  return { ...described(res), size, body: res.body! };
}
