/** Types and limits shared by the Worker and the web app. */

export type Kind = "image" | "video";

/**
 * Where a date comes from that is neither the camera's nor set by a person: the file's name, or the time the file was last
 * changed. "unsure": that, or when the file was put into the bucket it was imported from. "none": the photo has no date.
 */
export type DateFrom = "name" | "file" | "unsure" | "none";

export interface Photo {
  id: string;
  kind: Kind;
  filename: string;
  mime: string;
  size: number;
  width: number;
  height: number;
  duration: number | null;
  /** Camera wall-clock time, `YYYY-MM-DDTHH:MM:SS`, deliberately without a zone. Means nothing if `dateFrom` is "none". */
  takenAt: string;
  /** Left out when the date can be relied on. */
  dateFrom?: DateFrom;
  lat: number | null;
  lon: number | null;
  camera: string | null;
  lens: string | null;
  exposure: string | null;
  description: string;
  favorite: boolean;
  deletedAt: number | null;
  tags: string[];
  /** Who added it, when that isn't you. Such a photo has only what a share link reveals; the rest is left blank. */
  addedBy: string | null;
}

export interface NewPhoto {
  hash: string;
  filename: string;
  mime: string;
  size: number;
  width: number;
  height: number;
  duration: number | null;
  takenAt: string;
  lat: number | null;
  lon: number | null;
  camera: string | null;
  lens: string | null;
  exposure: string | null;
  /** False when `takenAt` is only the file's own time, because nothing recorded when it was taken. Older apps don't say. */
  dateKnown?: boolean | null;
  /** True when `takenAt` isn't even the file's own time, but when it was put into the place it is imported from. */
  onlyStored?: boolean;
  /** True when the app looked for a location in this type of file, whether or not it found one. */
  placeRead?: boolean;
}

/** West, south, east, north, in degrees. West is greater than east when it reaches across the 180th meridian. */
export type Area = [west: number, south: number, east: number, north: number];

/** Where photos were taken. */
export interface Places {
  located: number;
  /** Holds every located photo; null without any. */
  area: Area | null;
  /** Photos without a location whose files can still be searched for one. */
  unread: number;
  attribution: string;
}

/** Photos close together on the map. */
export interface Cluster {
  lat: number;
  lon: number;
  count: number;
  coverId: string;
  /** Holds exactly the photos of this cluster. */
  area: Area;
}

/** The deepest zoom the map and its tiles go to. */
export const MAX_ZOOM = 19;

/** What a share link reveals: no filename, location or camera. */
export interface SharedPhoto {
  id: string;
  kind: Kind;
  width: number;
  height: number;
  takenAt: string;
  /** Only ever "none" here. */
  dateFrom?: DateFrom;
  description: string;
}

export interface Album {
  id: string;
  title: string;
  /** Only its owner gets this. */
  shareToken: string | null;
  /** Anyone with the link can look at it. */
  viaLink: boolean;
  count: number;
  coverId: string | null;
  /** Whose album it is, when it isn't yours but you can add to it. */
  owner: string | null;
  /** How many people besides the owner can add to it. */
  contributors: number;
}

export interface AlbumPeople {
  contributors: { id: string; name: string; photos: number }[];
  /** Empty for everyone but the owner. */
  invites: PendingInvite[];
}

/** What someone sees before they accept an invitation to add to an album. */
export interface AlbumInvite {
  id: string;
  title: string;
  owner: string;
  viaLink: boolean;
  joined: boolean;
}

export interface Page<T> {
  photos: T[];
  nextCursor: string | null;
}

/** Photos that look alike. The largest comes first, and very large groups are cut short of `count`. */
export interface PhotoGroup {
  id: string;
  count: number;
  photos: Photo[];
}

/** What a photo looks like, 16 hex digits; `null` when it is too plain to compare. See fingerprint.ts. */
export interface Fingerprint {
  id: string;
  bits: string | null;
}

/** Photos that still need a fingerprint. */
export interface Unchecked {
  ids: string[];
  nextCursor: string | null;
  /** How many there are, on the first page only. */
  total: number | null;
}

export interface Month {
  /** "2024-05", or empty for the photos without a date. */
  month: string;
  count: number;
}

/** A photo whose date is only a guess, and what is better: the date in its name, or null for no date. */
export interface DateChange {
  id: string;
  filename: string;
  from: string;
  to: string | null;
}
export interface DateChanges {
  changes: DateChange[];
  next: string | null;
}
/** How many photos have such a date, and how many got another one that way. */
export interface DateCounts {
  unsure: number;
  redated: number;
}
export const MAX_DATES = 200;

/** An earlier year with photos from today's date. */
export interface Memory {
  year: string;
  count: number;
  coverId: string;
}

export interface Summary {
  photos: number;
  favorites: number;
  videos: number;
  trash: number;
  bytes: number;
  tags: { tag: string; count: number }[];
  /** Photos that can't be found by what is in them yet; null while that is switched off. */
  contentWaiting: number | null;
}

export type BulkAction =
  | { action: "favorite" | "unfavorite" | "trash" | "restore" | "delete" }
  | { action: "tag"; tag: string }
  | { action: "album-add" | "album-remove"; albumId: string };

export const VARIANTS = ["thumb", "preview", "original"] as const;
export type Variant = (typeof VARIANTS)[number];

export const MIMES: Record<string, { kind: Kind; ext: string }> = {
  "image/jpeg": { kind: "image", ext: "jpg" },
  "image/png": { kind: "image", ext: "png" },
  "image/webp": { kind: "image", ext: "webp" },
  "image/gif": { kind: "image", ext: "gif" },
  "image/avif": { kind: "image", ext: "avif" },
  "image/heic": { kind: "image", ext: "heic" },
  "image/heif": { kind: "image", ext: "heif" },
  "video/mp4": { kind: "video", ext: "mp4" },
  "video/quicktime": { kind: "video", ext: "mov" },
  "video/webm": { kind: "video", ext: "webm" },
};

/** Files above this size go up in parts: Cloudflare rejects request bodies over 100 MB. */
export const PART_SIZE = 32 * 1024 * 1024;
export const MAX_BULK = 300;
/** Each one is looked up in storage, which a single request can only do so many times. */
export const MAX_STORED = 40;
/** Each one takes a few queries, of which a request can only make so many. */
export const MAX_FINGERPRINTS = 10;
export const TRASH_DAYS = 30;

export interface User {
  id: string;
  name: string;
  isAdmin: boolean;
}

export interface Passkey {
  id: string;
  label: string;
  createdAt: number;
  lastUsedAt: number | null;
  /** The one this session signed in with. */
  current: boolean;
}

/** A person's password, as far as anyone gets to know. */
export interface PasswordInfo {
  /** Null without a password. */
  username: string | null;
  lastUsedAt: number | null;
  changedAt: number | null;
  /** Set through a link that the admin made. */
  byAdmin: boolean;
  /** Signed in so recently that changing it doesn't take the current one. */
  confirmed: boolean;
}

/** How a browser turns a password into the key it signs in with. */
export interface KeyRecipe {
  kdf: string;
  salt: string;
}

/** A new installation: whether the first person can make the admin's account right now. */
export type SetupState = "open" | "closed";

/** A phone, tablet or desktop app connected to an account. */
export interface Device {
  id: string;
  name: string;
  createdAt: number;
  lastUsedAt: number;
}

/** What the admin sees about someone: usage, never content. */
export interface Person extends User {
  status: "active" | "blocked";
  photos: number;
  bytes: number;
  passkeys: number;
}

export interface PendingInvite {
  id: string;
  name: string;
  expiresAt: number;
}

/** What a new password needs: NIST's minimum for a password that is the only thing asked for, and room for a passphrase. */
export const MIN_PASSWORD = 15;
export const MAX_PASSWORD = 256;
export const USERNAME = /^[a-z0-9][a-z0-9._-]{2,29}$/;
export const USERNAME_RULE = "A username has 3 to 30 letters without accents, digits, dots, hyphens or underscores, and starts with a letter or digit.";

export const INVITE_DAYS = 7;
/** How long the link that takes someone to another address of the library works. */
export const MOVE_MINUTES = 15;

// ---- Importing from somewhere else ----

/** A place to import from. Each kind is implemented in src/worker/sources.ts. */
export interface SourceInfo {
  /** What progress is kept under, so it must stay the same. */
  id: string;
  name: string;
  /** `bound`: chosen when the Worker is deployed. `bucket`: found with the key. */
  kind: "bound" | "bucket";
  /** Where a bucket's files have to stay, if it was made that way. */
  jurisdiction: string | null;
}

export interface Sources {
  sources: SourceInfo[];
  /** Whether a key is set up, with which all buckets can be listed. */
  byKey: boolean;
  /** Why some or all of them couldn't be listed. */
  problem: string | null;
}

export interface SourceFile {
  /** Stays the same for as long as the source has the file. */
  id: string;
  /** Changes whenever the contents do. */
  version: string;
  /** Folders and name, separated by "/". */
  path: string;
  size: number;
  /** Unix ms: when the file last changed, or if the source doesn't know, when it was put there. */
  modified: number;
  /** Whether `modified` is the file's own time rather than when it was put there. */
  ownTime: boolean;
  /** The type the source has on record, which may be wrong or empty. Null: only known once the file is looked at by itself. */
  type: string | null;
}

export interface SourcePage {
  /** Paths ending in "/"; only when looking at a single folder. */
  folders: string[];
  files: SourceFile[];
  /** Where to go on, today or in a week; null at the end. */
  next: string | null;
}

/** In the error of a request that was refused because the free plan's daily allowance is used up. */
export const DAILY_LIMIT = "daily-limit";
