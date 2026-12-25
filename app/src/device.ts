// The photos on this device: backing them up, and removing the ones that are safely stored.
import { batch, computed, effect, lifecycle, network, signal, Storage, untracked } from "nsh";
import { Device, type LocalItem } from "photoflare-native";

import { MAX_STORED } from "../../src/shared";
import { connection, send, signedOut } from "./api";
import { isWeb } from "./route";

/** What is known about an item that went up: valid only while the item's `rev` is still the same. */
export interface Entry {
  rev: string;
  hashes: string[];
  size: number;
  /** It is in the online trash: neither sent again nor counted as safe. */
  trashed: boolean;
}

interface Settings {
  /** Backs up by itself whenever the app is open. */
  auto: boolean;
  wifiOnly: boolean;
  folders: string[];
}

const CONCURRENCY = 2;
const BUCKETS = 64;

export type DeviceAccess = Awaited<ReturnType<typeof Device.access>>;

const access = signal<DeviceAccess>("unavailable");
const items = signal<LocalItem[]>([]);
const scanned = signal(false);
const scanning = signal(false);
const ledger = signal<ReadonlyMap<string, Entry>>(new Map());
const settings = signal<Settings>({ auto: false, wifiOnly: true, folders: [] });
const failures = signal<ReadonlyMap<string, string>>(new Map());
const running = signal<{ total: number; done: number } | null>(null);
const problem = signal("");
/** An update is about to restart the app. */
export const restarting = signal(false);
let onStored = () => {};
/** Changes whenever running work should end: a pause, another account. */
let session = 0;

export const device = { access, items, scanned, scanning, settings, failures, running, problem };

export const isDone = (item: LocalItem) => ledger().get(item.id)?.rev === item.rev;
export const pending = computed(() => items().filter((item) => !isDone(item)));
/** Uploaded, unchanged since, and removable; the server is asked again before anything goes. */
export const cleanable = computed(() =>
  items().filter((item) => item.removable && isDone(item) && !ledger().get(item.id)!.trashed),
);
export const entrySize = (item: LocalItem) => ledger().get(item.id)?.size ?? item.size;
/** Why nothing is being sent although there is something to send. */
export const waiting = computed(() => {
  const state = network();
  if (!state.online) return "Waiting for a connection";
  if (settings().wifiOnly && state.expensive) return "Waiting for Wi-Fi";
  return "";
});

// ---- What was uploaded, kept in pieces so one upload rewrites little ----

const bucketOf = (id: string) => {
  let n = 0;
  for (let i = 0; i < id.length; i++) n = (n * 31 + id.charCodeAt(i)) >>> 0;
  return n % BUCKETS;
};
const PREFIX = "uploaded:";

async function loadLedger() {
  const next = new Map<string, Entry>();
  await Promise.all(
    Array.from({ length: BUCKETS }, async (_, n) => {
      const saved = await Storage.getItem(PREFIX + n);
      if (saved) for (const [id, entry] of Object.entries(JSON.parse(saved) as Record<string, Entry>)) next.set(id, entry);
    }),
  );
  ledger.set(next);
}

async function changeLedger(change: (next: Map<string, Entry>) => void, ids: string[]) {
  const next = new Map(ledger());
  change(next);
  ledger.set(next);
  const touched = new Set(ids.map(bucketOf));
  const saved = new Map([...touched].map((n) => [n, {} as Record<string, Entry>]));
  for (const [id, entry] of next) {
    const bucket = saved.get(bucketOf(id));
    if (bucket) bucket[id] = entry;
  }
  // If it can't be kept, the item is hashed again next time and the server recognises it.
  await Promise.all([...saved].map(([n, entries]) => Storage.setItem(PREFIX + n, JSON.stringify(entries)).catch(() => {})));
}

export function setSettings(change: Partial<Settings>) {
  settings.set({ ...settings(), ...change });
  void Storage.setItem("backup", JSON.stringify(settings()));
}

// ---- Looking and uploading ----

export async function scan() {
  if (scanning()) return;
  scanning.set(true);
  try {
    access.set(await Device.access());
    if (access() !== "full" && access() !== "limited") return;
    items.set(await Device.list(settings().folders));
    scanned.set(true);
    problem.set("");
  } catch (err) {
    problem.set((err as Error).message);
  } finally {
    scanning.set(false);
  }
}

export async function allowAccess() {
  access.set(await Device.requestAccess());
  await scan();
}

export function pause() {
  session++;
  running.set(null);
}

/** Uploads everything that isn't up yet. */
export async function backUp() {
  const to = connection();
  if (running() || !to || waiting() || restarting()) return;
  const queue = pending().filter((item) => !failures().has(item.id));
  if (!queue.length) return;
  const mine = ++session;
  problem.set("");
  running.set({ total: queue.length, done: 0 });
  const live = () => mine === session;

  const work = async () => {
    for (let item = queue.shift(); item && live(); item = queue.shift()) {
      const { id, rev } = item;
      try {
        const up = await Device.upload(to.server, to.token, id);
        // Signed out or into another account meanwhile: this says nothing about the new one.
        if (connection()?.token !== to.token) return;
        await changeLedger((next) => next.set(id, { rev, hashes: up.hashes, size: up.size, trashed: up.trashed }), [id]);
      } catch (err) {
        if (!live()) return;
        const { code, message } = err as Error & { code?: string };
        if (code === "SIGNED_OUT") return signedOut();
        if (code === "OFFLINE") {
          problem.set(message);
          return pause();
        }
        failures.set(new Map(failures()).set(id, message));
      }
      if (live()) running.set({ total: running()!.total, done: running()!.done + 1 });
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, work));
  if (live()) running.set(null);
  onStored();
}

export function retryFailed() {
  failures.set(new Map());
  void backUp();
}

// ---- Cleaning up ----

/** Of the items that look safe, those whose every original the server has just confirmed it holds. */
export async function confirmStored(list: LocalItem[]): Promise<LocalItem[]> {
  const known = ledger();
  const hashes = [...new Set(list.flatMap((item) => known.get(item.id)?.hashes ?? []))];
  const safe = new Set<string>();
  for (let i = 0; i < hashes.length; i += MAX_STORED) {
    const { stored } = await send<{ stored: string[] }>("POST", "/api/photos/stored", { hashes: hashes.slice(i, i + MAX_STORED) });
    for (const hash of stored) safe.add(hash);
  }
  return list.filter((item) => {
    const entry = known.get(item.id);
    return item.removable && entry?.rev === item.rev && entry.hashes.length > 0 && entry.hashes.every((hash) => safe.has(hash));
  });
}

/** Asks the server once more, then the system to remove the items. Resolves with the ones that are gone. */
export async function cleanUp(list: LocalItem[], trash: boolean): Promise<LocalItem[]> {
  const safe = await confirmStored(list);
  if (!safe.length) return [];
  const gone = new Set(await Device.remove(safe.map(({ id, rev }) => ({ id, rev })), trash));
  await changeLedger((next) => gone.forEach((id) => next.delete(id)), [...gone]);
  items.set(items().filter((item) => !gone.has(item.id)));
  // What wasn't removed may have changed since it was listed.
  if (gone.size < safe.length) void scan();
  return safe.filter((item) => gone.has(item.id));
}

// ---- Life with an account ----

export async function startDevice(stored: () => void) {
  if (isWeb) return;
  onStored = stored;
  const saved = await Storage.getItem("backup");
  if (saved) settings.set({ ...settings(), ...(JSON.parse(saved) as Partial<Settings>) });
  await loadLedger();
  await scan();
}

/** Looks again when the app comes back, and carries on by itself if it is meant to. Belongs to a component. */
export function followDevice() {
  if (isWeb) return;
  effect(() => {
    const active = lifecycle() === "active";
    untracked(() => void (active && scanned() && scan()));
  });
  effect(() => {
    const ready = scanned() && settings().auto && !waiting() && !restarting() && !scanning() && items().length > 0;
    untracked(() => void (ready && backUp()));
  });
}

/** Another account knows nothing of what this one stored. */
export async function forgetDevice() {
  pause();
  batch(() => {
    ledger.set(new Map());
    failures.set(new Map());
    items.set([]);
    scanned.set(false);
    settings.set({ ...settings(), auto: false });
  });
  await Promise.all((await Storage.keys()).filter((key) => key.startsWith(PREFIX) || key === "backup").map((key) => Storage.removeItem(key)));
}
