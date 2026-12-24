import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ApiError } from "../app/web/http";
import { albumTitle, createImporter, outermost, type Done, type Imported, type ImportStore, type Issue, type Job } from "../app/web/importer";
import { DAILY_LIMIT, PART_SIZE, type Album, type SourceFile, type SourceInfo, type SourcePage } from "../src/shared";
import worker from "../src/worker/index";
import { bytes, Client, ORIGIN, reset, signedIn } from "./helpers";

let me: Client;
const source = env.IMPORT_BUCKET;

const hex = (data: ArrayBuffer) => [...new Uint8Array(data)].map((b) => b.toString(16).padStart(2, "0")).join("");
const sha256 = async (data: BufferSource) => hex(await crypto.subtle.digest("SHA-256", data));
const query = (values: Record<string, string>) => new URLSearchParams(values).toString();
const everything = async () =>
  (await source.list({ include: ["customMetadata", "httpMetadata"] })).objects.map((o) => [o.key, o.version, o.etag, o.uploaded.getTime(), o.customMetadata]);

beforeEach(async () => {
  await reset();
  me = await signedIn("owner");
  for (const { key } of (await source.list()).objects) await source.delete(key);
});

/** Every request goes through an environment whose source fails on anything but looking. */
const used = new Set<string>();
const guarded = {
  ...env,
  IMPORT_BUCKET: new Proxy(source, {
    get(bucket, name) {
      used.add(String(name));
      if (!["list", "head", "get"].includes(String(name))) throw new Error(`the source was asked to ${String(name)}`);
      return (bucket[name as "head"] as (...args: unknown[]) => unknown).bind(bucket);
    },
  }),
} as Env;

/** Requests of a signed-in person, answered by the Worker with this environment. */
async function ask(path: string, init: RequestInit = {}, client = me, as: Env = guarded): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set("cookie", [...client.cookies].map(([k, v]) => `${k}=${v}`).join("; "));
  const ctx = createExecutionContext();
  const res = await worker.fetch!(new Request(ORIGIN + path, { ...init, headers }) as never, as, ctx);
  await waitOnExecutionContext(ctx);
  return res;
}

const send = async <T>(method: string, path: string, body?: unknown): Promise<T> => {
  const res = await ask(path, { method, body: body === undefined ? undefined : JSON.stringify(body) });
  const answer = (await res.json()) as { error?: string; code?: string };
  if (!res.ok) throw new ApiError(answer.error!, res.status, answer.code);
  return answer as T;
};

// ---- The engine, against the real Worker, with a stand-in for what only a browser can do ----

function memoryStore(): ImportStore {
  const now = { job: null as Job | null, done: new Map<string, Done>(), issues: new Map<string, Issue>(), albums: new Map<string, string>() };
  const of = (kind: Issue["kind"]) => [...now.issues.values()].filter((i) => i.kind === kind).sort((a, b) => (a.key < b.key ? -1 : 1));
  return {
    job: async () => structuredClone(now.job),
    save: async (job, result) => {
      now.job = structuredClone(job);
      if (result?.done) now.done.set(result.key, result.done);
      if (result?.issue) now.issues.set(result.key, result.issue);
      else if (result) now.issues.delete(result.key);
    },
    done: async (key) => now.done.get(key) ?? null,
    issues: async (kind, after, limit) => of(kind).filter((i) => i.key > after).slice(0, limit),
    counts: async () => ({ skipped: of("skipped").length, failed: of("failed").length, date: of("date").length }),
    clearIssues: async () => now.issues.clear(),
    album: async (folder) => now.albums.get(folder) ?? null,
    saveAlbum: async (folder, id) => void now.albums.set(folder, id),
  };
}

type Bring = (file: SourceFile) => Promise<void> | void;

/** Like `bring.ts`, but the previews are made up. */
async function bring(file: SourceFile, stopped: () => boolean): Promise<Imported> {
  const res = await ask(`/api/import/r2/file?${query({ id: file.id, version: file.version, type: "image/jpeg" })}`);
  if (!res.ok) throw new ApiError(((await res.json()) as { error: string }).error, res.status);
  const hash = await sha256(await res.arrayBuffer());
  const reserved = await send<{ id: string; duplicate: boolean; trashed: boolean }>("POST", "/api/photos", {
    hash, mime: "image/jpeg", filename: file.path.split("/").pop(), size: file.size, width: 4, height: 3,
    takenAt: new Date(file.modified).toISOString().slice(0, 19), dateKnown: false, placeRead: true,
  });
  const { id } = reserved;
  if (reserved.trashed || reserved.duplicate) return { status: reserved.trashed ? "trashed" : "duplicate", photo: id, hash, dateKnown: false };
  await me.put(id, "thumb", bytes("t"));
  await me.put(id, "preview", bytes("p"));
  if (stopped()) throw new Error("Stopped");
  await send("POST", `/api/import/r2/copy/${id}`, { id: file.id, version: file.version });
  await send("POST", `/api/uploads/${id}/commit`);
  return { status: "added", photo: id, hash, dateKnown: false };
}

function importer(store: ImportStore, before: Bring = () => {}) {
  const brought: string[] = [];
  const it = createImporter({
    store,
    send,
    supports: (file) => /\.jpe?g$/i.test(file.path),
    bring: async (_source, file, stopped) => {
      await before(file);
      brought.push(file.path);
      return bring(file, stopped);
    },
    alone: async (run) => (await run(), true),
    changed: () => {},
  });
  return { ...it, brought };
}

const put = async (files: Record<string, string>) => {
  for (const [key, content] of Object.entries(files)) await source.put(key, content);
};
const albums = async () => Object.fromEntries((await me.json<Album[]>("/api/albums")).map((a) => [a.title, a.count]));

describe("who may import, and from where", () => {
  it("is for the admin only, in a browser", async () => {
    const other = await signedIn("other");
    const { id } = (await (await me.reserve("a")).res.json()) as { id: string };
    for (const path of ["", "/r2/files", "/r2/info?id=a", "/r2/file?id=a", "/twins?size=1"]) {
      expect((await ask(`/api/import${path}`, {}, other)).status, path).toBe(403);
      expect((await ask(`/api/import${path}`, {}, new Client())).status, path).toBe(401);
    }
    expect((await ask(`/api/import/r2/copy/${id}`, { method: "POST", body: "{}" }, other)).status).toBe(403);
    const { allowed } = await import("../src/worker/devices");
    expect([allowed("/api/import"), allowed("/api/import/r2/files"), allowed("/api/photos")]).toEqual([false, false, true]);
  });

  it("is off until a bucket is set up", async () => {
    const { IMPORT_BUCKET: _, ...without } = env;
    const off = (path: string) => ask(path, {}, me, without as unknown as Env);
    expect(await (await off("/api/import")).json()).toEqual({ sources: [] });
    const res = await off("/api/import/r2/files");
    expect(res.status).toBe(404);
    expect(((await res.json()) as { error: string }).error).toContain("Nothing to import from is set up");
    expect(await (await ask("/api/import")).json()).toEqual({ sources: [{ type: "r2", name: "R2 bucket" }] satisfies SourceInfo[] });
    expect((await ask("/api/import/dropbox/files")).status).toBe(404);
  });
});

describe("reading the source", () => {
  it("lists folders one level at a time and files at any depth, with their dates", async () => {
    await put({ "a.jpg": "a", "2024/b.jpg": "b", "2024/trip/c.jpg": "c", "2024/": "" });
    await source.put("2023/d.jpg", "d", { customMetadata: { mtime: "1577934245.5" }, httpMetadata: { contentType: "image/jpeg" } });
    const top = await send<SourcePage>("GET", "/api/import/r2/files");
    expect([top.folders, top.files.map((f) => f.path), top.next]).toEqual([["2023/", "2024/"], ["a.jpg"], null]);
    const deep = await send<SourcePage>("GET", "/api/import/r2/files?deep=1&folder=2024/");
    expect(deep.files.map((f) => f.path)).toEqual(["2024/b.jpg", "2024/trip/c.jpg"]);
    const dated = await send<SourceFile>("GET", "/api/import/r2/info?id=2023/d.jpg");
    expect(dated).toMatchObject({ modified: 1577934245500, ownTime: true, type: "image/jpeg", size: 1 });
    expect(top.files[0]).toMatchObject({ ownTime: false });
    expect(Date.now() - top.files[0]!.modified).toBeLessThan(60_000);
    expect((await ask("/api/import/r2/info?id=nope")).status).toBe(404);
  });

  it("goes on from any page, also later", async () => {
    await Promise.all(Array.from({ length: 503 }, (_, i) => source.put(`f/${String(i).padStart(4, "0")}.jpg`, "x")));
    const seen: string[] = [];
    let next: string | null = "";
    let pages = 0;
    for (; next !== null; pages++) {
      const page: SourcePage = await send("GET", `/api/import/r2/files?${query({ deep: "1", ...(next && { next }) })}`);
      seen.push(...page.files.map((f) => f.path));
      // Not a cursor that could expire while an import is paused.
      if (page.next) expect(page.next).toBe(page.files.at(-1)!.path);
      next = page.next;
    }
    expect(pages).toBeGreaterThan(1);
    expect(seen).toEqual(Array.from({ length: 503 }, (_, i) => `f/${String(i).padStart(4, "0")}.jpg`));
  });

  it("serves files whole or in ranges, never as a page, and not once they changed", async () => {
    const { etag } = (await source.put("x.html", "0123456789", { httpMetadata: { contentType: "text/html" } }))!;
    const url = `/api/import/r2/file?${query({ id: "x.html", version: etag, type: "text/html" })}`;
    const whole = await ask(url);
    expect([await whole.text(), whole.headers.get("content-type"), whole.headers.get("content-length")]).toEqual(["0123456789", "application/octet-stream", "10"]);
    const part = await ask(url, { headers: { range: "bytes=-3" } });
    expect([part.status, await part.text(), part.headers.get("content-range")]).toEqual([206, "789", "bytes 7-9/10"]);
    expect((await ask(url, { headers: { range: "bytes=10-" } })).status).toBe(416);
    await source.put("x.html", "9876543210");
    expect((await ask(url)).status).toBe(409);
    expect((await ask(url, { headers: { range: "bytes=0-1" } })).status).toBe(409);
  });
});

describe("copying originals", () => {
  it("copies large files in parts, byte for byte", async () => {
    const data = new Uint8Array(PART_SIZE + 5);
    for (let i = 0; i < data.length; i += 4096) data[i] = i / 4096;
    data.set([1, 2, 3, 4, 5], PART_SIZE);
    const { etag: version } = (await source.put("big.mp4", data))!;
    const file = { id: "big.mp4", version };
    const { res } = await me.reserve("big", { hash: `p:${"b".repeat(64)}`, size: data.length, mime: "video/mp4", filename: "big.mp4" });
    const { id } = (await res.json()) as { id: string };
    await expect(send("POST", `/api/import/r2/copy/${id}`, file)).rejects.toThrow("Copy large files in parts");
    const { uploadId } = await send<{ uploadId: string }>("POST", `/api/uploads/${id}/multipart`);
    await expect(send("POST", `/api/import/r2/copy/${id}`, { ...file, part: { number: 3, uploadId } })).rejects.toThrow("Malformed part");
    const parts = [];
    for (const number of [1, 2]) parts.push(await send("POST", `/api/import/r2/copy/${id}`, { ...file, part: { number, uploadId } }));
    await send("POST", `/api/uploads/${id}/multipart/complete`, { uploadId, parts });
    const copy = await env.BUCKET.get(`originals/${id}.mp4`);
    expect(copy!.size).toBe(data.length);
    expect(await sha256(await copy!.arrayBuffer())).toBe(await sha256(data));
  });

  it("refuses a file other than the one that was prepared", async () => {
    const { etag: version } = (await source.put("a.jpg", "b"))!;
    const { id } = (await (await me.reserve("a")).res.json()) as { id: string };
    await expect(send("POST", `/api/import/r2/copy/${id}`, { id: "a.jpg", version })).rejects.toThrow();
    expect(await env.BUCKET.head(`originals/${id}.jpg`)).toBeNull();
    await expect(send("POST", `/api/import/r2/copy/${id}`, { id: "a.jpg", version: "old" })).rejects.toThrow("was changed or removed");
  });

  it("only writes to the importing person's own unfinished uploads", async () => {
    const { etag: version } = (await source.put("a.jpg", "a"))!;
    const other = await signedIn("other");
    const { id } = (await (await other.reserve("a")).res.json()) as { id: string };
    await expect(send("POST", `/api/import/r2/copy/${id}`, { id: "a.jpg", version })).rejects.toThrow("Not found");
    const mine = await me.upload("a");
    await expect(send("POST", `/api/import/r2/copy/${mine.id}`, { id: "a.jpg", version })).rejects.toThrow("already uploaded");
  });

  it("finds finished files of the same size that were hashed in full", async () => {
    const full = await me.upload("abc");
    await me.upload("abd", { hash: `p:${"c".repeat(64)}` });
    expect(await send("GET", "/api/import/twins?size=3")).toEqual([{ id: full.id, trashed: false }]);
    expect(await send("GET", "/api/import/twins?size=x")).toEqual([]);
  });
});

describe("an import", () => {
  const MIXED = { "a.jpg": "a", "2024/b.jpg": "b", "2024/trip/c.jpg": "c", "2024/trip/copy of a.jpg": "a", "2024/notes.txt": "n", "2024/empty.jpg": "" };

  it("counts first, then brings everything in, makes albums and says what it left out", async () => {
    await put(MIXED);
    const it = importer(memoryStore());
    await it.check("r2", ["", "2024/"]);
    expect(await it.state()).toMatchObject({ phase: "ready", folders: [""], total: { files: 4, bytes: 4, unsupported: 2 } });
    expect((await me.list()).photos).toEqual([]);
    await it.start(true);
    expect(await it.state()).toMatchObject({ phase: "done", added: 3, known: 1, counts: { skipped: 2, failed: 0 } });
    expect((await it.issues("skipped", "")).map((i) => [i.path, i.reason])).toEqual([
      ["2024/empty.jpg", "This file is empty"], ["2024/notes.txt", "This file type isn’t supported"],
    ]);
    expect((await it.issues("date", "")).length).toBe(3);
    expect(await albums()).toEqual({ "2024": 1, "2024 / trip": 2 });
    const { photos } = await me.list();
    expect(photos).toHaveLength(3);
    expect(await (await me.call(`/media/${photos.find((p) => p.filename === "c.jpg")!.id}/original`)).text()).toBe("c");
    // The shared path of uploads ran, so the date is known to be a guess, and content search will look at them.
    expect((await env.DB.prepare("SELECT count(*) AS n FROM photos WHERE date_known = 0 AND place_read = 1").first())!.n).toBe(3);
    expect((await env.DB.prepare("SELECT count(*) AS n FROM photo_contents").first())!.n).toBe(3);
  });

  it("carries on after the tab was closed, without repeating or missing anything", async () => {
    const names = Array.from({ length: 95 }, (_, i) => `d/${String(i).padStart(2, "0")}.jpg`);
    await put(Object.fromEntries(names.map((name) => [name, name])));
    const store = memoryStore();
    let seen = 0;
    const first = importer(store, () => { if (++seen === 50) first.stop(); });
    await first.check("r2", [""]);
    await first.start(true);
    const paused = (await first.state())!;
    expect(paused).toMatchObject({ phase: "paused", note: "" });
    expect(paused.added).toBeGreaterThanOrEqual(47);
    expect(paused.added).toBeLessThan(95);

    const second = importer(store);
    await second.carryOn();
    expect(await second.state()).toMatchObject({ phase: "done", added: 95, known: 0, counts: { failed: 0 } });
    expect(second.brought).toHaveLength(95 - paused.added);
    expect(await albums()).toEqual({ d: 95 });
  });

  it("shows an import that was cut off as paused", async () => {
    await put({ "a.jpg": "a" });
    const store = memoryStore();
    const it = importer(store);
    await it.check("r2", [""]);
    await store.save({ ...(await store.job())!, phase: "running" });
    expect((await importer(store).state())!.phase).toBe("paused");
  });

  it("can be run again: what is there is not read again, what is new is added", async () => {
    await put(MIXED);
    const store = memoryStore();
    const first = importer(store);
    await first.check("r2", [""]);
    await first.start(true);
    await put({ "2024/new.jpg": "new" });
    const again = importer(store);
    await again.check("r2", [""]);
    await again.start(true);
    expect(again.brought).toEqual(["2024/new.jpg"]);
    expect(await again.state()).toMatchObject({ phase: "done", added: 1, known: 4 });
    // Another browser knows nothing, and the library still recognises everything.
    const elsewhere = importer(memoryStore());
    await elsewhere.check("r2", [""]);
    await elsewhere.start(true);
    expect(await elsewhere.state()).toMatchObject({ phase: "done", added: 0, known: 5 });
    expect((await me.list()).photos).toHaveLength(4);
    expect(await albums()).toEqual({ "2024": 2, "2024 / trip": 2 });
  });

  it("leaves what is in the trash there", async () => {
    await put({ "a.jpg": "a" });
    const { id } = await me.upload("a");
    await me.send("/api/photos/bulk", { ids: [id], action: "trash" });
    const it = importer(memoryStore());
    await it.check("r2", [""]);
    await it.start(true);
    expect((await it.issues("skipped", ""))[0]!.reason).toContain("in your trash");
    expect((await me.list()).photos).toEqual([]);
  });

  it("lists what failed and tries only that again, each time once", async () => {
    await put({ "a.jpg": "a", "b.jpg": "b", "c.jpg": "c" });
    let broken = true;
    const tried: string[] = [];
    const it = importer(memoryStore(), (file) => {
      tried.push(file.path);
      if (broken && file.path !== "a.jpg") throw new Error("This image is damaged or can’t be read");
    });
    await it.check("r2", [""]);
    await it.start(false);
    expect(await it.state()).toMatchObject({ phase: "done", added: 1, counts: { failed: 2 } });
    expect((await it.issues("failed", ""))[0]).toMatchObject({ path: "b.jpg", reason: "This image is damaged or can’t be read" });
    tried.length = 0;
    await it.retry();
    expect(tried.sort()).toEqual(["b.jpg", "c.jpg"]);
    expect(await it.state()).toMatchObject({ phase: "done", added: 1, counts: { failed: 2 } });
    broken = false;
    await source.delete("c.jpg");
    await it.retry();
    expect(await it.state()).toMatchObject({ phase: "done", added: 2, counts: { failed: 1 } });
    expect((await it.issues("failed", ""))[0]!.reason).toBe("It’s no longer there");
    expect(await albums()).toEqual({});
  });

  it("pauses at a daily limit or without a connection, and blames no file for it", async () => {
    for (const error of [new ApiError("The daily limit is used up", 503, DAILY_LIMIT), new ApiError("Too many", 429), new ApiError("No connection", 0)]) {
      await reset();
      me = await signedIn("owner");
      await put({ "a.jpg": "a", "b.jpg": "b" });
      let limited = true;
      const it = importer(memoryStore(), (file) => { if (limited && file.path === "b.jpg") throw error; });
      await it.check("r2", [""]);
      await it.start(true);
      expect(await it.state()).toMatchObject({ phase: "paused", note: error.message, counts: { failed: 0 } });
      limited = false;
      await it.carryOn();
      expect(await it.state()).toMatchObject({ phase: "done", added: 2, note: "" });
    }
  });

  it("pauses when the server fails again and again, not when one file does", async () => {
    await put(Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`${i}.jpg`, String(i)])));
    const one = importer(memoryStore(), (file) => { if (file.path === "4.jpg") throw new ApiError("Oops", 500); });
    await one.check("r2", [""]);
    await one.start(false);
    expect(await one.state()).toMatchObject({ phase: "done", added: 8, counts: { failed: 1 } });
    const all = importer(memoryStore(), () => { throw new ApiError("Oops", 500); });
    await all.check("r2", [""]);
    await all.start(false);
    const state = (await all.state())!;
    expect(state).toMatchObject({ phase: "paused", counts: { failed: 2 } });
    expect(state.note).toContain("keeps failing");
  });

  it("says so when the database's daily allowance is used up", async () => {
    const spent = { ...env, DB: { prepare() { throw new Error("D1_ERROR: Your account has exceeded D1's free tier daily row write limit."); } } };
    const res = await ask("/api/import", {}, me, spent as unknown as Env);
    expect([res.status, ((await res.json()) as { code: string }).code]).toEqual([503, DAILY_LIMIT]);
  });
});

describe("the source", () => {
  it("is never changed: not by importing, failing, retrying, or deleting what was imported", async () => {
    await put({ "a.jpg": "a", "t/b.jpg": "b", "t/c.txt": "c", "d.jpg": "d" });
    const before = await everything();
    const it = importer(memoryStore(), (file) => { if (file.path === "d.jpg") throw new Error("broken"); });
    await it.check("r2", [""]);
    await it.start(true);
    await it.retry();
    const ids = (await me.list()).photos.map((p) => p.id);
    expect(ids).toHaveLength(2);
    await send("POST", "/api/photos/bulk", { ids, action: "trash" });
    await send("POST", "/api/photos/bulk", { ids, action: "delete" });
    await worker.scheduled({ cron: "17 3 * * *" } as ScheduledController, guarded);
    expect(await everything()).toEqual(before);
    expect(before).toHaveLength(4);
  });

  // The guard throws on anything else, so this sums up every test above.
  afterEach(() => expect([...used].filter((name) => !["list", "head", "get"].includes(name))).toEqual([]));

  it("is only within reach of the code that reads it", async () => {
    const files = (import.meta as unknown as { glob: (pattern: string, options: object) => object }).glob("../src/worker/*.ts", { query: "?raw", import: "default", eager: true }) as Record<string, string>;
    expect(Object.keys(files).length).toBeGreaterThan(5);
    expect(Object.entries(files).filter(([, code]) => code.includes("IMPORT_BUCKET")).map(([name]) => name)).toEqual(["../src/worker/sources.ts"]);
  });
});

it("names albums after folders and visits nested choices once", () => {
  expect(albumTitle("a.jpg")).toBeNull();
  expect(albumTitle("2024//Summer trip /a.jpg")).toBe("2024 / Summer trip");
  expect(albumTitle(`${"x".repeat(150)}/a.jpg`)).toHaveLength(100);
  expect(outermost(["b/", "a/c/", "a/", "ab/", "a/"])).toEqual(["a/", "ab/", "b/"]);
  expect(outermost(["a/", ""])).toEqual([""]);
});
