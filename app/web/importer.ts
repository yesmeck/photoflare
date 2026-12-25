/**
 * Works through a source page by page and keeps track, whatever the source is. Progress is saved after every file, so an
 * import can stop anywhere and go on later. It knows nothing of the page it runs in: `host.ts` gives it what it needs.
 */
import { DAILY_LIMIT, MAX_STORED, type Album, type SourceFile, type SourcePage } from "../../src/shared";
import { nameDate } from "../../src/name-date";
import { ApiError } from "./http";

export type Phase = "checking" | "ready" | "running" | "paused" | "done";

export interface Job {
  id: string;
  source: string;
  /** Paths ending in "/", or "" for everything. */
  folders: string[];
  /** Whether folders become albums. */
  albums: boolean;
  phase: Phase;
  /** What a look through the folders found: files that can be imported, their size, and files that can't. */
  total: { files: number; bytes: number; unsupported: number };
  /** Where it is: the index in `folders`, and the page there. */
  folder: number;
  next: string | null;
  /** Goes up with every "try again", which only looks at what failed before. */
  round: number;
  added: number;
  known: number;
  /** Why it paused. */
  note: string;
}

/** Something to tell the person about one file. `date`: it was imported, but its date may be wrong. */
export interface Issue {
  key: string;
  kind: "skipped" | "failed" | "date";
  id: string;
  path: string;
  reason: string;
  round: number;
}

/** A file that is in the library. */
export interface Done {
  key: string;
  version: string;
  hash: string;
  photo: string;
  job: string;
}

export type Counts = Record<Issue["kind"], number>;
export type State = (Job & { counts: Counts }) | null;

/** What survives closing the tab. */
export interface ImportStore {
  job(): Promise<Job | null>;
  /** Saves the job, and with it, at once, what became of a file. Without an issue, an earlier one is settled. */
  save(job: Job, result?: { key: string; done?: Done; issue?: Issue }): Promise<void>;
  done(key: string): Promise<Done | null>;
  issues(kind: Issue["kind"], after: string, limit: number): Promise<Issue[]>;
  counts(): Promise<Counts>;
  clearIssues(): Promise<void>;
  album(folder: string): Promise<string | null>;
  saveAlbum(folder: string, id: string): Promise<void>;
}

export type Imported = { status: "added" | "duplicate" | "trashed"; photo: string; hash: string; dateKnown: boolean } & Pick<SourceFile, "modified" | "ownTime">;

export interface Needs {
  store: ImportStore;
  send<T>(method: string, path: string, body?: unknown): Promise<T>;
  supports(file: SourceFile): boolean;
  /** Prepares a file and gets it into the library the way an upload does. Gives up between two steps once `stopped`. */
  bring(source: string, file: SourceFile, stopped: () => boolean): Promise<Imported>;
  /** Runs it unless another tab is importing; says whether it did. */
  alone(run: () => Promise<void>): Promise<boolean>;
  changed(state: State): void;
}

const CONCURRENCY = 3;
/** This many server errors in a row mean that something is wrong with the server, not with the files. */
const TROUBLE = 3;
const MAX_SIZE = 50 * 1024 ** 3;

type Arrived = { photo: string; file: SourceFile };

/** Ends the run without holding it against any file. */
class Halt extends Error {}

/** "2024/Summer trip/a.jpg" → "2024 / Summer trip", or null for a file in no folder. */
export function albumTitle(path: string): string | null {
  const title = path.split("/").slice(0, -1).map((part) => part.trim()).filter(Boolean).join(" / ");
  return title.length > 100 ? `…${title.slice(-99).trim()}` : title || null;
}

/** Leaves out folders inside other chosen ones, so no file is visited twice. */
export const outermost = (folders: string[]) =>
  [...new Set(folders)].filter((folder) => !folders.some((other) => other !== folder && folder.startsWith(other))).sort();

export function createImporter({ store, send, supports, bring, alone, changed }: Needs) {
  let job: Job | null = null;
  let busy = false;
  let stopping = false;
  const stopped = () => stopping;
  const tell = async () => changed(await state());

  async function state(): Promise<State> {
    job ??= await store.job();
    if (!job) return null;
    // Saved as running by a tab that was closed.
    const phase = !busy && (job.phase === "running" || job.phase === "checking") ? "paused" : job.phase;
    return { ...job, phase, counts: await store.counts() };
  }

  const keyOf = (id: string) => `${job!.source}:${id}`;
  const page = (now: Job, folder: string, next: string | null) =>
    send<SourcePage>("GET", `/api/import/${encodeURIComponent(now.source)}/files?${new URLSearchParams({ deep: "1", folder, ...(next === null ? {} : { next }) })}`);

  const infoPath = (now: Job, id: string) => `/api/import/${encodeURIComponent(now.source)}/info?${new URLSearchParams({ id })}`;
  /** Only the name says what it is, and this one doesn't. */
  const unclear = (file: SourceFile) => file.type === null && !/\.[^./]+$/.test(file.path);

  const refusal = (file: SourceFile): string | null =>
    !unclear(file) && !supports(file) ? "This file type isn’t supported"
    : file.size === 0 ? "This file is empty"
    : file.size > MAX_SIZE ? "Files over 50 GB can’t be imported"
    : null;

  /** Counts what is there. Nothing is kept of it but the sums. */
  async function check(source: string, folders: string[]): Promise<void> {
    if (busy) throw new Error("An import is running");
    const ran = await alone(async () => {
      busy = true;
      stopping = false;
      const now: Job = {
        id: crypto.randomUUID(), source, folders: outermost(folders), albums: false, phase: "checking",
        total: { files: 0, bytes: 0, unsupported: 0 }, folder: 0, next: null, round: 0, added: 0, known: 0, note: "",
      };
      job = now;
      try {
        for (const folder of now.folders) {
          let next: string | null = null;
          do {
            const found: SourcePage = await page(now, folder, next);
            for (const file of found.files) {
              if (refusal(file)) now.total.unsupported++;
              else {
                now.total.files++;
                now.total.bytes += file.size;
              }
            }
            next = found.next;
            await tell();
          } while (next !== null && !stopping);
        }
        now.phase = "ready";
        if (stopping) return;
        await store.clearIssues();
        await store.save(now);
      } finally {
        busy = false;
        // Unless it was saved, whatever was there before still counts.
        job = null;
        await tell();
      }
    });
    if (!ran) throw new Error("An import is running in another tab");
  }

  /** Starts what was checked, or goes on with what was paused. */
  async function run(change: (now: Job) => void = () => {}): Promise<void> {
    if (busy) return;
    const ran = await alone(async () => {
      // Another tab may have come further.
      job = await store.job();
      if (!job) return;
      busy = true;
      stopping = false;
      const now = job;
      change(now);
      now.phase = "running";
      now.note = "";
      try {
        await store.save(now);
        await tell();
        await work(now);
        now.phase = "done";
      } catch (err) {
        now.phase = "paused";
        now.note = stopping ? "" : (err as Error).message;
      } finally {
        busy = false;
        await store.save(now).catch(() => {});
        await tell();
      }
    });
    if (!ran) throw new Error("An import is running in another tab");
  }

  async function work(now: Job): Promise<void> {
    const albums = now.albums ? await albumFinder(now) : null;
    let trouble = 0;

    /** What went wrong: the file's own fault gives a reason, anything else ends the run. */
    const blame = (err: unknown): string => {
      if (err instanceof Halt || stopping) throw err;
      const { message } = err as Error;
      if (!(err instanceof ApiError)) return message;
      if (err.code === DAILY_LIMIT || err.status === 429 || err.status === 0 || err.status === 401 || err.status === 403) throw new Halt(message);
      if (err.status < 500) return message;
      if (++trouble < TROUBLE) return message;
      throw new Halt(`The server keeps failing: ${message}. If you are on Cloudflare’s free plan, today’s limits may be used up.`);
    };

    const one = async (listed: SourceFile): Promise<string | null> => {
      let file = listed;
      const key = keyOf(file.id);
      const issue = (kind: Issue["kind"], reason: string): Issue => ({ key, kind, id: file.id, path: file.path, reason, round: now.round });
      try {
        if (unclear(file) && file.size > 0) file = await send<SourceFile>("GET", infoPath(now, file.id));
        const refused = refusal(file);
        if (refused) {
          await store.save(now, { key, issue: issue("skipped", refused) });
          return null;
        }
        const { status, photo, hash, dateKnown, modified, ownTime } = await bring(now.source, file, stopped);
        trouble = 0;
        if (status === "trashed") {
          await store.save(now, { key, issue: issue("skipped", "It’s in your trash. Restore it there to keep it") });
          return null;
        }
        if (status === "added") now.added++;
        else now.known++;
        const named = nameDate(file.path.split("/").pop()!);
        const day = (time: string | number) => new Date(time).toLocaleDateString();
        await store.save(now, {
          key,
          done: { key, version: file.version, hash, photo, job: now.id },
          issue: status === "added" && !dateKnown
            ? issue("date", named ? `Dated ${day(named)}, from its name` : ownTime ? `Dated ${day(modified)}, when the file was last changed` : "No date. It’s at the end of your library")
            : undefined,
        });
        return photo;
      } catch (err) {
        await store.save(now, { key, issue: issue("failed", blame(err)) });
        return null;
      }
    };

    /** A few files at a time. If it is cut short, all of it is looked at again, and what is done is recognised. */
    const some = async (files: SourceFile[]): Promise<void> => {
      const photos: Arrived[] = [];
      const earlier: { file: SourceFile; done: Done }[] = [];
      const queue: SourceFile[] = [];
      for (const file of files) {
        const done = await store.done(keyOf(file.id));
        if (done?.version !== file.version) queue.push(file);
        else if (done.job === now.id) photos.push({ photo: done.photo, file });
        else if (done.hash.startsWith("p:")) queue.push(file);
        else earlier.push({ file, done });
      }
      if (earlier.length) {
        // Imported another time: if it is still there, it needn't be read again.
        const { stored } = await send<{ stored: string[] }>("POST", "/api/photos/stored", { hashes: [...new Set(earlier.map((e) => e.done.hash))] });
        for (const { file, done } of earlier) {
          if (!stored.includes(done.hash)) {
            queue.push(file);
            continue;
          }
          now.known++;
          await store.save(now, { key: done.key, done: { ...done, job: now.id } });
          photos.push({ photo: done.photo, file });
        }
      }
      let failure: unknown = null;
      const worker = async () => {
        for (let file = queue.shift(); file && !failure && !stopping; file = queue.shift()) {
          try {
            const photo = await one(file);
            if (photo) photos.push({ photo, file });
          } catch (err) {
            failure ??= err;
          }
          await tell();
        }
      };
      await Promise.all(Array.from({ length: CONCURRENCY }, worker));
      if (failure) throw failure;
      if (stopping) throw new Halt("");
      if (albums) await albums(photos);
      await tell();
    };

    const inChunks = async (files: SourceFile[]) => {
      for (let i = 0; i < files.length; i += MAX_STORED) await some(files.slice(i, i + MAX_STORED));
    };

    while (now.folder < now.folders.length) {
      const { files, next } = await page(now, now.folders[now.folder]!, now.next);
      await inChunks(files);
      now.next = next;
      if (next === null) now.folder++;
      await store.save(now);
    }

    if (now.round === 0) return;
    let after = "";
    for (;;) {
      const failed = await store.issues("failed", after, MAX_STORED);
      if (!failed.length) return;
      after = failed.at(-1)!.key;
      const files: SourceFile[] = [];
      for (const issue of failed.filter((i) => i.round < now.round)) {
        if (stopping) throw new Halt("");
        try {
          files.push(await send<SourceFile>("GET", infoPath(now, issue.id)));
        } catch (err) {
          const gone = err instanceof ApiError && err.status === 404;
          await store.save(now, { key: issue.key, issue: { ...issue, round: now.round, reason: gone ? "It’s no longer there" : blame(err) } });
        }
      }
      await inChunks(files);
    }
  }

  /** Puts photos into the album of their folder, which is made when first needed. */
  async function albumFinder(now: Job) {
    const mine = (await send<Album[]>("GET", "/api/albums")).filter((album) => album.owner === null);
    const known = new Map<string, string>();
    const find = async (title: string): Promise<string> => {
      const folder = `${now.source}:${title}`;
      const saved = known.get(title) ?? (await store.album(folder));
      // Remembered by id, so renaming the album doesn't lead to a second one.
      const album = known.has(title) ? { id: saved! } : (mine.find((a) => a.id === saved) ?? mine.find((a) => a.title === title));
      const id = album?.id ?? (await send<Album>("POST", "/api/albums", { title })).id;
      if (!known.has(title)) await store.saveAlbum(folder, id);
      known.set(title, id);
      return id;
    };
    return async (photos: Arrived[]) => {
      const byTitle = new Map<string, string[]>();
      for (const { photo, file } of photos) {
        const title = albumTitle(file.path);
        if (title) byTitle.set(title, [...(byTitle.get(title) ?? []), photo]);
      }
      for (const [title, ids] of byTitle) await send("POST", "/api/photos/bulk", { ids, action: "album-add", albumId: await find(title) });
    };
  }

  return {
    state,
    check,
    start: (albums: boolean) => run((now) => { now.albums = albums; }),
    carryOn: () => run(),
    retry: () => run((now) => { now.round++; }),
    stop: () => { stopping = true; },
    issues: (kind: Issue["kind"], after: string) => store.issues(kind, after, 50),
    busy: () => busy,
  };
}
