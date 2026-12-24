/**
 * Stands in for R2's S3-compatible API, on top of local buckets. It works out every signature itself, apart from the
 * library the app signs with, and takes nothing but GET and HEAD.
 */
export const KEY = { R2_IMPORT_ACCOUNT_ID: "0123456789abcdef0123456789abcdef", R2_IMPORT_ACCESS_KEY_ID: "a1b2c3d4e5f60718293a4b5c6d7e8f90", R2_IMPORT_SECRET_ACCESS_KEY: "test-secret/with+signs=" };

export interface FakeBucket {
  name: string;
  jurisdiction?: string;
  bucket: R2Bucket;
}
export interface Asked {
  method: string;
  host: string;
  path: string;
  headers: Headers;
}

const utf8 = (text: string) => new TextEncoder().encode(text);
const hex = (data: ArrayBuffer) => [...new Uint8Array(data)].map((b) => b.toString(16).padStart(2, "0")).join("");
async function hmac(key: BufferSource, text: string): Promise<ArrayBuffer> {
  return crypto.subtle.sign("HMAC", await crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]), utf8(text));
}

/** AWS Signature Version 4, from the address exactly as it was sent. */
export async function signatureOf(method: string, url: string, headers: Headers, secret: string): Promise<string> {
  const [, scope = "", names = ""] = /Credential=[^/]+\/([^,]+),\s*SignedHeaders=([^,]+)/.exec(headers.get("authorization") ?? "") ?? [];
  const [, host = "", path = "", query = ""] = /^https:\/\/([^/]+)([^?]*)\??(.*)$/.exec(url) ?? [];
  const canonical = [
    method, path, query.split("&").sort().join("&"),
    ...names.split(";").map((name) => `${name}:${name === "host" ? host : headers.get(name)!.trim()}`), "",
    names, headers.get("x-amz-content-sha256"),
  ].join("\n");
  let key: ArrayBuffer = utf8(`AWS4${secret}`).buffer as ArrayBuffer;
  for (const part of scope.split("/")) key = await hmac(key, part);
  const text = ["AWS4-HMAC-SHA256", headers.get("x-amz-date"), scope, hex(await crypto.subtle.digest("SHA-256", utf8(canonical)))].join("\n");
  return hex(await hmac(key, text));
}

const xml = (text: string) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
const failure = (status: number, code: string, method = "GET") =>
  new Response(method === "HEAD" ? null : `<?xml version="1.0" encoding="UTF-8"?><Error><Code>${code}</Code><Message>About key ${KEY.R2_IMPORT_ACCESS_KEY_ID}</Message></Error>`, { status });

export function fakeR2(buckets: FakeBucket[]) {
  const asked: Asked[] = [];
  /** Set to have it answer something else. */
  const world = { asked, buckets, instead: null as ((asked: Asked) => Response | null) | null };

  async function answer(request: Request): Promise<Response> {
    const { method, headers } = request;
    const url = new URL(request.url);
    const now: Asked = { method, host: url.host, path: url.pathname + url.search, headers };
    asked.push(now);
    const [, jurisdiction = "default"] = new RegExp(`^${KEY.R2_IMPORT_ACCOUNT_ID}(?:\\.(eu|us|fedramp))?\\.r2\\.cloudflarestorage\\.com$`).exec(url.host) ?? [null, "none"];
    if (jurisdiction === "none") throw new Error(`a signed request went to ${url.host}`);
    if (method !== "GET" && method !== "HEAD") throw new Error(`R2 was asked to ${method}`);
    const other = world.instead?.(now);
    if (other) return other;
    if (!headers.get("authorization")?.includes(`Credential=${KEY.R2_IMPORT_ACCESS_KEY_ID}/`)) return failure(403, "InvalidAccessKeyId", method);
    if (headers.get("authorization")!.split("Signature=")[1] !== (await signatureOf(method, request.url, headers, KEY.R2_IMPORT_SECRET_ACCESS_KEY))) {
      return failure(403, "SignatureDoesNotMatch", method);
    }
    const here = world.buckets.filter((b) => (b.jurisdiction ?? "default") === jurisdiction);
    if (url.pathname === "/") {
      return new Response(`<ListAllMyBucketsResult><Buckets>${here.map((b) => `<Bucket><CreationDate>2026-01-01T00:00:00.000Z</CreationDate><Name>${b.name}</Name></Bucket>`).join("")}</Buckets></ListAllMyBucketsResult>`);
    }
    const [, name = "", rest] = /^\/([^/]+)(?:\/(.*))?$/s.exec(url.pathname) ?? [];
    const found = here.find((b) => b.name === name);
    if (!found) return failure(404, "NoSuchBucket", method);
    return rest ? file(found.bucket, decodeURIComponent(rest), method, headers) : list(found.bucket, url.searchParams);
  }

  async function list(bucket: R2Bucket, query: URLSearchParams): Promise<Response> {
    const page = await bucket.list({
      prefix: query.get("prefix") ?? undefined, delimiter: query.get("delimiter") ?? undefined, limit: Number(query.get("max-keys")),
      cursor: query.get("continuation-token") ?? undefined, startAfter: query.get("start-after") ?? undefined,
    });
    return new Response(`<?xml version="1.0" encoding="UTF-8"?><ListBucketResult><IsTruncated>${page.truncated}</IsTruncated>${
      page.truncated ? `<NextContinuationToken>${xml(page.cursor)}</NextContinuationToken>` : ""}${
      page.objects.map((o) => `<Contents><Key>${xml(o.key)}</Key><Size>${o.size}</Size><LastModified>${o.uploaded.toISOString()}</LastModified><ETag>${xml(o.httpEtag)}</ETag><StorageClass>STANDARD</StorageClass></Contents>`).join("")}${
      page.delimitedPrefixes.map((p) => `<CommonPrefixes><Prefix>${xml(p)}</Prefix></CommonPrefixes>`).join("")}</ListBucketResult>`);
  }

  async function file(bucket: R2Bucket, key: string, method: string, headers: Headers): Promise<Response> {
    const head = await bucket.head(key);
    if (!head) return failure(404, "NoSuchKey", method);
    if (headers.has("if-match") && headers.get("if-match") !== head.httpEtag) return failure(412, "PreconditionFailed", method);
    const answer = new Headers({
      etag: head.httpEtag, "last-modified": head.uploaded.toUTCString(), "content-type": head.httpMetadata?.contentType ?? "application/octet-stream",
      ...Object.fromEntries(Object.entries(head.customMetadata ?? {}).map(([name, value]) => [`x-amz-meta-${name}`, value])),
    });
    const [, from, to] = /^bytes=(\d+)-(\d+)$/.exec(headers.get("range") ?? "") ?? [];
    const range = from === undefined ? undefined : { offset: Number(from), length: Math.min(Number(to), head.size - 1) - Number(from) + 1 };
    answer.set("content-length", String(range?.length ?? head.size));
    if (method === "HEAD") return new Response(null, { headers: answer });
    if (range) answer.set("content-range", `bytes ${range.offset}-${range.offset + range.length - 1}/${head.size}`);
    const object = (await bucket.get(key, { range })) as R2ObjectBody;
    return new Response(object.body, { status: range ? 206 : 200, headers: answer });
  }

  return Object.assign(world, { fetch: async (input: RequestInfo | URL, init?: RequestInit) => answer(new Request(input, init)) });
}
