// A list that arrives page by page, and values that reload when something changed.
import { effect, signal, untracked } from "nsh";

import type { Page } from "../../src/shared";
import { request } from "./api";

export type Feed<T extends { id: string }> = ReturnType<typeof createFeed<T>>;

/** Belongs to the component that makes it. A new path starts over; a new `version` re-reads without emptying the list. */
export function createFeed<T extends { id: string }>(path: () => string | null, version: () => number = () => 0) {
  const photos = signal<T[]>([]);
  const cursor = signal<string | null>(null);
  const loaded = signal(false);
  const error = signal("");
  let run = 0;
  let loading = false;
  let shown: string | null = null;

  const load = async (from: string | null) => {
    const target = shown;
    if (target === null) return;
    const mine = ++run;
    loading = true;
    error.set("");
    try {
      const page = await request<Page<T>>(from ? `${target}${target.includes("?") ? "&" : "?"}cursor=${encodeURIComponent(from)}` : target);
      if (mine !== run) return;
      const known = new Set(from ? photos().map((p) => p.id) : []);
      photos.set(from ? [...photos(), ...page.photos.filter((p) => !known.has(p.id))] : page.photos);
      cursor.set(page.nextCursor);
      loaded.set(true);
    } catch (err) {
      if (mine === run) error.set((err as Error).message);
    } finally {
      if (mine === run) loading = false;
    }
  };

  effect(() => {
    const next = path();
    version();
    untracked(() => {
      if (next !== shown) {
        shown = next;
        photos.set([]);
        cursor.set(null);
        loaded.set(false);
      }
      void load(null);
    });
    return () => void run++;
  });

  return {
    photos,
    loaded,
    error,
    update: (change: (photos: T[]) => T[]) => photos.set(change(photos())),
    loadMore: () => void (cursor() && !loading && !error() && load(cursor())),
    retry: () => void load(cursor()),
  };
}

/** The last value `path` gave; kept while it loads again. */
export function createResource<T>(path: () => string | null, version: () => number): () => T | null {
  const value = signal<T | null>(null);
  let shown: string | null = null;
  effect(() => {
    const next = path();
    version();
    let live = true;
    untracked(() => {
      if (next !== shown) {
        shown = next;
        value.set(null);
      }
      // The page shows what is wrong; a missing count is not worth a message of its own.
      if (next) request<T>(next).then((v) => void (live && value.set(v)), () => {});
    });
    return () => {
      live = false;
    };
  });
  return () => value();
}
