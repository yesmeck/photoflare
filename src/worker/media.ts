import type { Variant } from "../shared";
import { objectKey, type PhotoRow } from "./library";

/** Parses a single `bytes=` range. Null means "send everything", "invalid" means 416. */
export function parseRange(header: string | null, size: number): { offset: number; length: number } | null | "invalid" {
  const match = header?.match(/^bytes=(\d*)-(\d*)$/);
  if (!match || (!match[1] && !match[2])) return null;
  if (!match[1]) {
    const length = Math.min(Number(match[2]), size);
    return length > 0 ? { offset: size - length, length } : "invalid";
  }
  const offset = Number(match[1]);
  const end = match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
  return offset >= size || end < offset ? "invalid" : { offset, length: end - offset + 1 };
}

export async function serveMedia(
  env: Env,
  request: Request,
  row: PhotoRow,
  variant: Variant,
  opts: { maxAge: number; download?: boolean },
): Promise<Response> {
  const etag = `"${row.id}-${variant}"`;
  const headers = new Headers({
    etag,
    "cache-control": `private, max-age=${opts.maxAge}${opts.maxAge > 86400 ? ", immutable" : ""}`,
    "x-content-type-options": "nosniff",
    "content-security-policy": "default-src 'none'; sandbox",
    "referrer-policy": "no-referrer",
  });
  if (request.headers.get("if-none-match") === etag) return new Response(null, { status: 304, headers });

  const range = variant === "original" ? parseRange(request.headers.get("range"), row.size) : null;
  if (range === "invalid") {
    return new Response(null, { status: 416, headers: { "content-range": `bytes */${row.size}` } });
  }
  const object = await env.BUCKET.get(objectKey(row, variant), range ? { range } : undefined);
  if (!object) return new Response("Not found", { status: 404 });

  headers.set(
    "content-type",
    variant === "original" ? row.mime : (object.httpMetadata?.contentType ?? "application/octet-stream"),
  );
  if (variant === "original") headers.set("accept-ranges", "bytes");
  if (opts.download) {
    headers.set("content-disposition", `attachment; filename*=UTF-8''${encodeURIComponent(row.filename).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16)}`)}`);
  }
  if (range) {
    headers.set("content-range", `bytes ${range.offset}-${range.offset + range.length - 1}/${row.size}`);
    headers.set("content-length", String(range.length));
    return new Response(object.body, { status: 206, headers });
  }
  headers.set("content-length", String(object.size));
  return new Response(object.body, { headers });
}
