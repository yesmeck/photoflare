import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { Page } from "../shared";
import { request } from "./api";

const NAVIGATE = "app:navigate";

const subscribe = (notify: () => void) => {
  window.addEventListener("popstate", notify);
  window.addEventListener(NAVIGATE, notify);
  return () => {
    window.removeEventListener("popstate", notify);
    window.removeEventListener(NAVIGATE, notify);
  };
};

export function useUrl(): URL {
  return new URL(useSyncExternalStore(subscribe, () => location.href));
}

export function navigate(url: string | URL, replace = false): void {
  if (replace) history.replaceState(history.state, "", url);
  else history.pushState({ inApp: true }, "", url);
  window.dispatchEvent(new Event(NAVIGATE));
}

export interface Feed<T> {
  photos: T[];
  /** False until the first page for this URL has arrived. */
  loaded: boolean;
  hasMore: boolean;
  error: string | null;
  loadMore: () => void;
  retry: () => void;
  update: (change: (photos: T[]) => T[]) => void;
}

/** Cursor-paged list. Changing `url` starts over; bumping `version` refreshes in place. */
export function useFeed<T>(url: string, version: number): Feed<T> {
  const [state, setState] = useState({ url: "", photos: [] as T[], cursor: null as string | null, error: null as string | null });
  const busy = useRef(false);
  const run = useRef(0);

  const load = useCallback(
    async (cursor: string | null) => {
      const id = ++run.current;
      busy.current = true;
      try {
        const next = new URL(url, location.origin);
        if (cursor) next.searchParams.set("cursor", cursor);
        const page = await request<Page<T>>(next.pathname + next.search);
        if (id !== run.current) return;
        setState((s) => ({
          url,
          photos: cursor ? [...s.photos, ...page.photos] : page.photos,
          cursor: page.nextCursor,
          error: null,
        }));
      } catch (err) {
        if (id === run.current) {
          setState((s) => ({ ...(s.url === url ? s : { photos: [], cursor: null }), url, error: (err as Error).message }));
        }
      } finally {
        if (id === run.current) busy.current = false;
      }
    },
    [url],
  );

  useEffect(() => {
    void load(null);
  }, [load, version]);

  const current = state.url === url;
  const { cursor, error } = state;
  return {
    photos: current ? state.photos : [],
    loaded: current,
    hasMore: current && cursor !== null,
    error: current ? state.error : null,
    loadMore: useCallback(() => {
      // After a failure only an explicit retry asks again.
      if (!busy.current && cursor && !error) void load(cursor);
    }, [cursor, error, load]),
    retry: useCallback(() => void load(cursor), [cursor, load]),
    update: useCallback((change) => setState((s) => ({ ...s, photos: change(s.photos) })), []),
  };
}

/** Small JSON resource; keeps showing the last value while it refreshes. */
export function useResource<T>(url: string | null, version: number): T | null {
  const [state, setState] = useState<{ url: string; data: T } | null>(null);
  useEffect(() => {
    if (!url) return;
    let live = true;
    request<T>(url).then(
      (data) => live && setState({ url, data }),
      () => live && setState((s) => (s?.url === url ? s : null)),
    );
    return () => {
      live = false;
    };
  }, [url, version]);
  return state && state.url === url ? state.data : null;
}
