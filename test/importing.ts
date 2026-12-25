/** An import as a browser does it, against the real Worker, with a stand-in for what only a browser can do. */
import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { ApiError } from "../app/web/http";
import { createImporter, type Done, type Imported, type ImportStore, type Issue, type Job } from "../app/web/importer";
import type { SourceFile } from "../src/shared";
import worker from "../src/worker/index";
import { bytes, ORIGIN, type Client } from "./helpers";

const hex = (data: ArrayBuffer) => [...new Uint8Array(data)].map((b) => b.toString(16).padStart(2, "0")).join("");
export const sha256 = async (data: BufferSource) => hex(await crypto.subtle.digest("SHA-256", data));
export const query = (values: Record<string, string>) => new URLSearchParams(values).toString();

/** Who asks, and the environment the Worker runs in. */
export const world = {} as { me: Client; env: Env };

/** Requests of a signed-in person, answered by the Worker with this environment. */
export async function ask(path: string, init: RequestInit = {}, client = world.me, as: Env = world.env): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set("cookie", [...client.cookies].map(([k, v]) => `${k}=${v}`).join("; "));
  const ctx = createExecutionContext();
  const res = await worker.fetch!(new Request(ORIGIN + path, { ...init, headers }) as never, as, ctx);
  await waitOnExecutionContext(ctx);
  return res;
}

export const send = async <T>(method: string, path: string, body?: unknown): Promise<T> => {
  const res = await ask(path, { method, body: body === undefined ? undefined : JSON.stringify(body) });
  const answer = (await res.json()) as { error?: string; code?: string };
  if (!res.ok) throw new ApiError(answer.error!, res.status, answer.code);
  return answer as T;
};

export function memoryStore(): ImportStore {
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

export type Bring = (file: SourceFile) => Promise<void> | void;

/** Like `bring.ts`, but the previews are made up. */
async function bring(source: string, file: SourceFile, stopped: () => boolean): Promise<Imported> {
  const res = await ask(`/api/import/${encodeURIComponent(source)}/file?${query({ id: file.id, version: file.version, type: "image/jpeg" })}`);
  if (!res.ok) throw new ApiError(((await res.json()) as { error: string }).error, res.status);
  const time = { modified: Number(res.headers.get("x-file-time")), ownTime: res.headers.get("x-file-time-own") === "1" };
  const hash = await sha256(await res.arrayBuffer());
  const reserved = await send<{ id: string; duplicate: boolean; trashed: boolean }>("POST", "/api/photos", {
    hash, mime: "image/jpeg", filename: file.path.split("/").pop(), size: file.size, width: 4, height: 3,
    takenAt: new Date(time.modified).toISOString().slice(0, 19), dateKnown: false, onlyStored: !time.ownTime, placeRead: true,
  });
  const { id } = reserved;
  if (reserved.trashed || reserved.duplicate) return { status: reserved.trashed ? "trashed" : "duplicate", photo: id, hash, dateKnown: false, ...time };
  await world.me.put(id, "thumb", bytes("t"));
  await world.me.put(id, "preview", bytes("p"));
  if (stopped()) throw new Error("Stopped");
  await send("POST", `/api/import/${encodeURIComponent(source)}/copy/${id}`, { id: file.id, version: file.version });
  await send("POST", `/api/uploads/${id}/commit`);
  return { status: "added", photo: id, hash, dateKnown: false, ...time };
}

export function importer(store: ImportStore, before: Bring = () => {}) {
  const brought: string[] = [];
  const it = createImporter({
    store,
    send,
    supports: (file) => /\.jpe?g$/i.test(file.path),
    bring: async (source, file, stopped) => {
      await before(file);
      brought.push(file.path);
      return bring(source, file, stopped);
    },
    alone: async (run) => (await run(), true),
    changed: () => {},
  });
  return { ...it, brought };
}
