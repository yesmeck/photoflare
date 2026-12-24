/** Turns a file on this device into an uploaded photo. All decoding happens here, in the browser. */
import exifr from "exifr";
import { fingerprint } from "../../src/fingerprint";
import { MIMES, PART_SIZE, type Fingerprint, type NewPhoto, type Photo } from "../../src/shared";
import { ApiError, request, send } from "./http";

const THUMB_EDGE = 640;
const PREVIEW_EDGE = 2560;
/** Above this a full hash would need the whole file in memory, so only its ends are hashed. */
export const FULL_HASH_LIMIT = 200 * 1024 * 1024;

const BY_EXTENSION: Record<string, string> = {
  jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp", gif: "image/gif", avif: "image/avif",
  heic: "image/heic", heif: "image/heif", mp4: "video/mp4", m4v: "video/mp4", mov: "video/quicktime", webm: "video/webm",
};

export const ACCEPT = [...Object.keys(MIMES), ...Object.keys(BY_EXTENSION).map((e) => `.${e}`)].join(",");

export function mimeOf(file: Pick<File, "name" | "type">): string | null {
  if (Object.hasOwn(MIMES, file.type)) return file.type;
  return BY_EXTENSION[file.name.split(".").pop()?.toLowerCase() ?? ""] ?? null;
}

export type Result = { status: "added"; photo: Photo } | { status: "duplicate" | "restored"; id: string };

export async function ingest(file: File): Promise<Result> {
  const mime = mimeOf(file);
  if (!mime) throw new Error("This file type isn’t supported");
  if (file.size === 0) throw new Error("This file is empty");

  const hash = await hashFile(file);
  const media = await readMedia(file, mime);
  const result = await add({ hash, mime, filename: file.name.slice(-255), size: file.size, ...media.meta }, media, (id) =>
    file.size <= PART_SIZE
      ? retry(() => putBlob(`/api/uploads/${id}/original`, file, mime))
      : sendParts(id, file.size, (part, uploadId, offset) =>
          putBlob(`/api/uploads/${id}/multipart/${part}?uploadId=${encodeURIComponent(uploadId)}`, file.slice(offset, offset + PART_SIZE), "application/octet-stream")));
  if (result.status !== "trashed") return result;
  await send("POST", "/api/photos/bulk", { ids: [result.id], action: "restore" });
  return { status: "restored", id: result.id };
}

const sending = new Map<string, Promise<unknown>>();

/** The one way into the library: reserve a row, send the previews and the original, commit. */
export async function add(
  photo: NewPhoto,
  media: Media,
  sendOriginal: (id: string) => Promise<unknown>,
): Promise<{ status: "added"; photo: Photo } | { status: "duplicate"; id: string } | { status: "trashed"; id: string }> {
  // Two copies of a file at the same time would share a row, and the slower one would find it closed.
  while (sending.has(photo.hash)) await sending.get(photo.hash);
  const run = async () => {
    const { id, duplicate, trashed } = await send<{ id: string; duplicate: boolean; trashed: boolean }>("POST", "/api/photos", photo);
    if (trashed) return { status: "trashed" as const, id };
    if (duplicate) return { status: "duplicate" as const, id };
    await Promise.all([
      retry(() => putBlob(`/api/uploads/${id}/thumb`, media.thumb)),
      retry(() => putBlob(`/api/uploads/${id}/preview`, media.preview)),
      sendOriginal(id),
    ]);
    const added = await retry(() => send<Photo>("POST", `/api/uploads/${id}/commit`));
    // The photo is safe by now. If this fails, the Similar photos page catches up on it.
    if (added.kind === "image") {
      await look(media.thumb)
        .then((bits) => send("POST", "/api/similar/fingerprints", { fingerprints: [{ id, bits } satisfies Fingerprint] }))
        .catch(() => {});
    }
    return { status: "added" as const, photo: added };
  };
  const mine = run();
  sending.set(photo.hash, mine.catch(() => {}));
  try {
    return await mine;
  } finally {
    sending.delete(photo.hash);
  }
}

/** What a thumbnail looks like, to find similar photos. A damaged one is as good as blank. */
async function look(thumb: Blob): Promise<string | null> {
  const bitmap = await createImageBitmap(thumb).catch(() => null);
  if (!bitmap) return null;
  const { width, height } = bitmap;
  const ctx = new OffscreenCanvas(width, height).getContext("2d")!;
  ctx.fillStyle = "#fff"; // behind transparent pictures
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(bitmap, 0, 0);
  bitmap.close();
  return fingerprint(ctx.getImageData(0, 0, width, height).data, width, height);
}

/** What a photo that is already in the library looks like. */
export async function lookAt(url: string): Promise<string | null> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`The server answered ${res.status}`);
  return look(await res.blob());
}

const putBlob = (url: string, body: Blob, type = body.type) =>
  request(url, { method: "PUT", body, headers: { "content-type": type } });

export async function sendParts(
  id: string,
  size: number,
  sendPart: (part: number, uploadId: string, offset: number) => Promise<unknown>,
): Promise<void> {
  const { uploadId } = await retry(() => send<{ uploadId: string }>("POST", `/api/uploads/${id}/multipart`));
  const parts: unknown[] = [];
  for (let offset = 0, n = 1; offset < size; offset += PART_SIZE, n++) {
    parts.push(await retry(() => sendPart(n, uploadId, offset)));
  }
  await send("POST", `/api/uploads/${id}/multipart/complete`, { uploadId, parts });
}

/** Retries dropped connections and server errors; a 4xx or a used-up limit will not get better by asking again. */
export async function retry<T>(run: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await run();
    } catch (err) {
      if (attempt === 3 || (err instanceof ApiError && (err.code || (err.status >= 400 && err.status < 500)))) throw err;
      await new Promise((resolve) => setTimeout(resolve, 1000 * 2 ** attempt));
    }
  }
}

export async function hashFile(file: File): Promise<string> {
  if (file.size <= FULL_HASH_LIMIT) return hex(await crypto.subtle.digest("SHA-256", await file.arrayBuffer()));
  return hashOfEnds(file.size, file.slice(0, HASH_EDGE), file.slice(-HASH_EDGE));
}

export const HASH_EDGE = 8 * 1024 * 1024;
/** Stands in for the hash of a large file, given its first and last bytes. */
export async function hashOfEnds(size: number, start: Blob, end: Blob): Promise<string> {
  const sample = new Blob([String(size), start, end]);
  return `p:${hex(await crypto.subtle.digest("SHA-256", await sample.arrayBuffer()))}`;
}

const hex = (buffer: ArrayBuffer) =>
  [...new Uint8Array(buffer)].map((b) => b.toString(16).padStart(2, "0")).join("");

// ---- Images ----

export interface Media {
  meta: Omit<NewPhoto, "hash" | "mime" | "filename" | "size">;
  thumb: Blob;
  preview: Blob;
}

export const readMedia = (file: File, mime: string): Promise<Media> =>
  MIMES[mime]!.kind === "video" ? readVideo(file) : readImage(file, mime);

async function readImage(file: File, mime: string): Promise<Media> {
  const [bitmap, exif] = await Promise.all([decode(file, mime), readExif(file, mime)]);
  try {
    return {
      meta: { width: bitmap.width, height: bitmap.height, duration: null, ...exif, placeRead: true, takenAt: exif.takenAt ?? localTime(new Date(file.lastModified)), dateKnown: exif.takenAt !== null },
      thumb: await render(bitmap, bitmap.width, bitmap.height, THUMB_EDGE, 0.8),
      preview: await render(bitmap, bitmap.width, bitmap.height, PREVIEW_EDGE, 0.85),
    };
  } finally {
    bitmap.close();
  }
}

async function decode(file: File, mime: string): Promise<ImageBitmap> {
  try {
    return await createImageBitmap(file);
  } catch {
    if (mime !== "image/heic" && mime !== "image/heif") throw new Error("This image is damaged or can’t be read");
    // Only Safari reads HEIC natively. The decoder is about 3 MB, so it loads on first need.
    const { heicTo } = (await import(/* @vite-ignore */ "/heic.js" as string)) as typeof import("heic-to/csp");
    try {
      return await heicTo({ blob: file, type: "bitmap" });
    } catch {
      throw new Error("This HEIC image can’t be read");
    }
  }
}

async function render(source: CanvasImageSource, width: number, height: number, edge: number, quality: number): Promise<Blob> {
  const scale = Math.min(1, edge / Math.max(width, height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const ctx = canvas.getContext("2d")!;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
  const encode = (type: string) => new Promise<Blob | null>((done) => canvas.toBlob(done, type, quality));
  // Safari can't encode WebP and silently returns PNG instead.
  let blob = await encode("image/webp");
  if (blob?.type !== "image/webp") blob = await encode("image/jpeg");
  canvas.width = 0;
  if (!blob) throw new Error("This browser couldn’t create a preview");
  return blob;
}

type Exif = Pick<NewPhoto, "lat" | "lon" | "camera" | "lens" | "exposure"> & { takenAt: string | null };

async function readExif(file: File, mime: string): Promise<Exif> {
  let tags: Record<string, unknown> = {};
  try {
    // Raw values: exifr would otherwise turn the zone-less camera time into a Date in this device's zone.
    const source = /hei[cf]|avif/.test(mime) ? ((await findTiff(file)) ?? file) : file;
    tags = (await exifr.parse(source, { tiff: true, exif: true, gps: true, reviveValues: false, translateValues: false })) ?? {};
  } catch {
    // No readable EXIF is normal for screenshots and messaging apps.
  }
  const text = (v: unknown) => (typeof v === "string" ? v.replace(/\0/g, "").trim().slice(0, 100) || null : null);
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
  const make = text(tags.Make);
  const model = text(tags.Model);
  const time = num(tags.ExposureTime);
  const exposure = [
    time && (time < 0.4 ? `1/${Math.round(1 / time)} s` : `${Number(time.toFixed(1))} s`),
    num(tags.FNumber) && `f/${Number(num(tags.FNumber)!.toFixed(1))}`,
    num(tags.FocalLength) && `${Math.round(num(tags.FocalLength)!)} mm`,
    num(tags.ISO) && `ISO ${num(tags.ISO)}`,
  ].filter(Boolean);
  const place = placeOf(num(tags.latitude), num(tags.longitude));
  return {
    takenAt: exifTime(tags.DateTimeOriginal) ?? exifTime(tags.CreateDate),
    lat: place?.lat ?? null,
    lon: place?.lon ?? null,
    camera: model && make && !model.toLowerCase().startsWith(make.split(" ")[0]!.toLowerCase()) ? `${make} ${model}` : model,
    lens: text(tags.LensModel),
    exposure: exposure.join(" · ") || null,
  };
}

/**
 * Finds the EXIF payload inside a HEIC/AVIF container. exifr's own container parser rejects files whose
 * `ftyp` box is over 50 bytes, but reads the payload fine once it is cut out.
 */
async function findTiff(file: Blob): Promise<ArrayBuffer | null> {
  const buffer = await file.arrayBuffer();
  const view = new DataView(buffer);
  for (let i = 0; i + 10 <= view.byteLength; i++) {
    if (view.getUint8(i) !== 0x45 || view.getUint32(i) !== 0x45786966 /* "Exif" */ || view.getUint16(i + 4) !== 0) continue;
    const magic = view.getUint32(i + 6);
    if (magic === 0x49492a00 || magic === 0x4d4d002a) return buffer.slice(i + 6, i + 6 + 256 * 1024);
  }
  return null;
}

/** "2024:05:01 10:00:00" → "2024-05-01T10:00:00", or null for blank and impossible dates. */
export function exifTime(value: unknown): string | null {
  const m = typeof value === "string" && value.match(/^(\d{4})[:-](\d{2})[:-](\d{2})[ T](\d{2}):(\d{2}):(\d{2})/);
  if (!m) return null;
  const iso = `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}`;
  const date = new Date(`${iso}Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(iso) && Number(m[1]) > 1800 ? iso : null;
}

function localTime(date: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())}T${p(date.getHours())}:${p(date.getMinutes())}:${p(date.getSeconds())}`;
}

// ---- Videos ----

/** With a `url` the picture comes from there, and `file` only has to hold the first and last 4 MB. */
export async function readVideo(file: Blob & { lastModified: number }, remote?: string): Promise<Media> {
  const recorded = await mp4Time(file);
  const { lat, lon } = (await mp4Place(file)) ?? { lat: null, lon: null };
  const base = { takenAt: localTime(recorded ?? new Date(file.lastModified)), dateKnown: recorded !== null, placeRead: true, lat, lon, camera: null, lens: null, exposure: null };
  const url = remote ?? URL.createObjectURL(file);
  const patience = remote ? 60_000 : 15_000;
  const video = document.createElement("video");
  try {
    video.muted = true;
    video.playsInline = true;
    video.preload = "auto";
    video.src = url;
    await event(video, "loadeddata", patience);
    const { videoWidth: width, videoHeight: height } = video;
    if (!width) throw new Error("no picture");
    const duration = Number.isFinite(video.duration) ? video.duration : null;
    video.currentTime = Math.min(0.5, (duration ?? 0) / 2);
    await event(video, "seeked", patience);
    return {
      meta: { ...base, width, height, duration },
      thumb: await render(video, width, height, THUMB_EDGE, 0.8),
      preview: await render(video, width, height, PREVIEW_EDGE, 0.85),
    };
  } catch {
    // The original is still worth keeping when this browser lacks the codec (often HEVC).
    const card = document.createElement("canvas");
    card.width = 640;
    card.height = 360;
    const ctx = card.getContext("2d")!;
    ctx.fillStyle = "#3a403c";
    ctx.fillRect(0, 0, 640, 360);
    const blob = await render(card, 640, 360, THUMB_EDGE, 0.8);
    return { meta: { ...base, width: 640, height: 360, duration: null }, thumb: blob, preview: blob };
  } finally {
    video.removeAttribute("src");
    video.load();
    if (!remote) URL.revokeObjectURL(url);
  }
}

function event(video: HTMLVideoElement, name: string, patience: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("timed out")), patience);
    const settle = (run: () => void) => () => {
      clearTimeout(timer);
      run();
    };
    video.addEventListener(name, settle(resolve), { once: true });
    video.addEventListener("error", settle(() => reject(new Error("cannot decode"))), { once: true });
  });
}

/** Reads the recording time from an MP4/MOV `mvhd` box, which sits near the start or the end of the file. */
export async function mp4Time(file: Blob): Promise<Date | null> {
  const edge = 4 * 1024 * 1024;
  for (const slice of [file.slice(0, edge), file.slice(-edge)]) {
    const view = new DataView(await slice.arrayBuffer());
    for (let i = 0; i + 16 <= view.byteLength; i++) {
      if (view.getUint32(i) !== 0x6d766864 /* "mvhd" */) continue;
      const seconds = view.getUint8(i + 4) === 1 ? Number(view.getBigUint64(i + 8)) : view.getUint32(i + 8);
      const date = new Date((seconds - 2_082_844_800) * 1000); // counted from 1904
      return date.getFullYear() >= 1990 && date.getTime() < Date.now() + 86_400_000 ? date : null;
    }
  }
  return null;
}

/** Where an MP4/MOV was recorded: phones write it as text like "+59.3293+018.0686+012.000/", after one of two names. */
export async function mp4Place(file: Blob): Promise<Place | null> {
  const edge = 4 * 1024 * 1024;
  for (const slice of [file.slice(0, edge), file.slice(-edge)]) {
    // One character per byte.
    const text = new TextDecoder("windows-1252").decode(await slice.arrayBuffer());
    for (const { index } of text.matchAll(/\u00a9xyz|location\.ISO6709/g)) {
      const found = text.slice(index, index + 64 * 1024).match(/([+-]\d{2}\.\d+)([+-]\d{3}\.\d+)[+-/]/);
      if (found) return placeOf(Number(found[1]), Number(found[2]));
    }
  }
  return null;
}

// ---- Locations of photos that are already in the library ----

export interface Place { lat: number; lon: number }

/** Some cameras write 0,0 when they have no fix. */
const placeOf = (lat: number | null, lon: number | null): Place | null =>
  lat !== null && lon !== null && (lat !== 0 || lon !== 0) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180 ? { lat, lon } : null;

/** Reads as little of the stored original as its type allows. */
export async function readPlace({ url, mime, size }: { url: string; mime: string; size: number }): Promise<Place | null> {
  const part = async (from: number, to: number): Promise<Blob> => {
    // Not kept by the browser: originals are large, and this is the only time they are read.
    const res = await fetch(url, { headers: { range: `bytes=${from}-${to - 1}` }, cache: "no-store" });
    if (!res.ok) throw new ApiError(`The server answered ${res.status}`, res.status);
    return res.blob();
  };
  const edge = 4 * 1024 * 1024;
  if (MIMES[mime]?.kind === "video") {
    if (size <= 2 * edge) return mp4Place(await part(0, size));
    return (await mp4Place(await part(0, edge))) ?? mp4Place(await part(size - edge, size));
  }
  // A JPEG starts with its EXIF; the other types may have it anywhere.
  const { lat, lon } = await readExif(new File([await part(0, mime === "image/jpeg" ? Math.min(size, 256 * 1024) : size)], "photo"), mime);
  return lat !== null && lon !== null ? { lat, lon } : null;
}

// ---- Dropped folders ----

export async function filesFromDrop(data: DataTransfer): Promise<File[]> {
  const entries = [...data.items].map((item) => item.webkitGetAsEntry()).filter((e) => e !== null);
  const files: File[] = [];
  const walk = async (entry: FileSystemEntry): Promise<void> => {
    if (entry.isFile) {
      files.push(await new Promise<File>((ok, fail) => (entry as FileSystemFileEntry).file(ok, fail)));
      return;
    }
    const reader = (entry as FileSystemDirectoryEntry).createReader();
    for (;;) {
      // readEntries returns at most 100 at a time.
      const batch = await new Promise<FileSystemEntry[]>((ok, fail) => reader.readEntries(ok, fail));
      if (batch.length === 0) return;
      for (const child of batch) await walk(child);
    }
  };
  for (const entry of entries) await walk(entry);
  return files;
}
