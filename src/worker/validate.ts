import { HTTPException } from "hono/http-exception";
import {
  MAX_BULK, MAX_DATES, MAX_FINGERPRINTS, MAX_STORED, MAX_ZOOM, MIMES, USERNAME, USERNAME_RULE,
  type Area, type BulkAction, type DateChange, type Fingerprint, type NewPhoto,
} from "../shared";

const bad = (message: string): never => {
  throw new HTTPException(400, { message });
};

export function object(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : bad("Expected a JSON object");
}

export function text(value: unknown, name: string, max: number, min = 1): string {
  if (typeof value !== "string") return bad(`${name} must be text`);
  const trimmed = value.trim();
  if (trimmed.length < min || trimmed.length > max) return bad(`${name} must be ${min}–${max} characters`);
  return trimmed;
}

export function sha256(value: unknown, name: string): string {
  return typeof value === "string" && /^[0-9a-f]{64}$/.test(value) ? value : bad(`${name} is malformed`);
}

/** Only whole-file hashes: a fingerprint doesn't prove that every byte arrived. */
export function hashes(value: unknown): string[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_STORED) {
    return bad(`hashes must list 1–${MAX_STORED} files`);
  }
  return value.map((hash) => sha256(hash, "hash"));
}

function optionalText(value: unknown, name: string): string | null {
  return value == null || value === "" ? null : text(value, name, 200);
}

function number(value: unknown, name: string, min: number, max: number): number {
  return typeof value === "number" && value >= min && value <= max ? value : bad(`${name} is out of range`);
}

export function dateTime(value: unknown): string {
  return typeof value === "string" &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(value) &&
    new Date(`${value}Z`).toJSON()?.slice(0, 19) === value
    ? value
    : bad("takenAt must be a real date, YYYY-MM-DDTHH:MM:SS");
}

export function date(value: unknown): string {
  return typeof value === "string" && dateTime(`${value}T00:00:00`) ? value : bad("Expected a date, YYYY-MM-DD");
}

/** "west,south,east,north" */
export function area(value: unknown): Area {
  const [west, south, east, north, ...rest] = typeof value === "string" ? value.split(",").map((n) => (n.trim() ? Number(n) : NaN)) : [];
  if (rest.length) return bad("Expected an area: west,south,east,north");
  return [number(west, "west", -180, 180), number(south, "south", -90, 90), number(east, "east", -180, 180), number(north, "north", -90, 90)];
}

export const zoom = (value: unknown): number =>
  number(typeof value === "string" && /^\d+$/.test(value) ? Number(value) : NaN, "zoom", 0, MAX_ZOOM);

/** Where a photo was taken, or null when its file doesn't say. */
export function place(body: unknown): { lat: number; lon: number } | null {
  const b = object(body);
  return b.lat == null && b.lon == null ? null : { lat: number(b.lat, "lat", -90, 90), lon: number(b.lon, "lon", -180, 180) };
}

export function tag(value: unknown): string {
  return text(value, "tag", 50).toLowerCase().replace(/\s+/g, " ");
}

export function newPhoto(body: unknown): NewPhoto {
  const b = object(body);
  const mime = text(b.mime, "mime", 50);
  if (!Object.hasOwn(MIMES, mime)) bad(`${mime} files are not supported`);
  const hash = text(b.hash, "hash", 80);
  if (!/^(p:)?[0-9a-f]{64}$/.test(hash)) bad("hash is malformed");
  const located = b.lat != null && b.lon != null;
  return {
    hash,
    mime,
    filename: text(b.filename, "filename", 255),
    size: Math.trunc(number(b.size, "size", 1, 50 * 1024 ** 3)),
    width: Math.trunc(number(b.width, "width", 1, 100_000)),
    height: Math.trunc(number(b.height, "height", 1, 100_000)),
    duration: b.duration == null ? null : number(b.duration, "duration", 0, 1e7),
    takenAt: dateTime(b.takenAt),
    lat: located ? number(b.lat, "lat", -90, 90) : null,
    lon: located ? number(b.lon, "lon", -180, 180) : null,
    camera: optionalText(b.camera, "camera"),
    lens: optionalText(b.lens, "lens"),
    exposure: optionalText(b.exposure, "exposure"),
    placeRead: b.placeRead === true,
    dateKnown: typeof b.dateKnown === "boolean" ? b.dateKnown : null,
    onlyStored: b.onlyStored === true,
  };
}

export function dateChanges(value: unknown): Pick<DateChange, "id" | "from" | "to">[] {
  if (!Array.isArray(value) || !value.length || value.length > MAX_DATES) return bad(`changes must list 1–${MAX_DATES} photos`);
  return value.map((item) => {
    const b = object(item);
    return { id: text(b.id, "id", 40), from: dateTime(b.from), to: b.to === null ? null : dateTime(b.to) };
  });
}

export function bulkRequest(body: unknown): { ids: string[]; op: BulkAction } {
  const b = object(body);
  const ids = b.ids;
  if (!Array.isArray(ids) || ids.length === 0 || ids.length > MAX_BULK || !ids.every((id) => typeof id === "string")) {
    return bad(`ids must list 1–${MAX_BULK} photos`);
  }
  switch (b.action) {
    case "favorite":
    case "unfavorite":
    case "trash":
    case "restore":
    case "delete":
      return { ids, op: { action: b.action } };
    case "tag":
      return { ids, op: { action: "tag", tag: tag(b.tag) } };
    case "album-add":
    case "album-remove":
      return { ids, op: { action: b.action, albumId: text(b.albumId, "albumId", 40) } };
    default:
      return bad("Unknown action");
  }
}

export function fingerprints(value: unknown): Fingerprint[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_FINGERPRINTS) {
    return bad(`fingerprints must list 1–${MAX_FINGERPRINTS} photos`);
  }
  return value.map((item) => {
    const { id, bits } = object(item);
    if (bits !== null && !(typeof bits === "string" && /^[0-9a-f]{16}$/.test(bits))) return bad("bits is malformed");
    return { id: text(id, "id", 40), bits };
  });
}

/** Which file to copy; `part` for one piece of a large one. */
export function copyRequest(body: unknown): { id: string; version: string; part: { number: number; uploadId: string } | null } {
  const b = object(body);
  // Not `text`, which trims: a file's name may start or end with a space.
  if (typeof b.id !== "string" || !b.id || b.id.length > 2000) return bad("id is malformed");
  const file = { id: b.id, version: text(b.version, "version", 200) };
  if (b.part === undefined) return { ...file, part: null };
  const part = object(b.part);
  const n = number(part.number, "part", 1, 10_000);
  if (!Number.isInteger(n)) bad("part is malformed");
  return { ...file, part: { number: n, uploadId: text(part.uploadId, "uploadId", 2000) } };
}

/** Shape only; the WebAuthn library checks everything inside. */
export function credential<T extends { id: string; response: object }>(value: unknown): T {
  const b = object(value);
  object(b.response);
  text(b.id, "id", 2000);
  return b as unknown as T;
}

export function username(value: unknown): string {
  const name = text(value, "Username", 60).toLowerCase();
  return USERNAME.test(name) ? name : bad(USERNAME_RULE);
}

/** What a browser made of a password, never the password itself. */
export const passwordKey = (value: unknown): string => sha256(value, "key");

export const newPassword = (b: Record<string, unknown>) => ({
  username: username(b.username), key: passwordKey(b.key), kdf: text(b.kdf, "kdf", 100),
});
