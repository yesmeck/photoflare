// The library's HTTP API. A browser is signed in with a cookie; an app holds a token of its own.
import { signal, Storage } from "nsh";

import { MAX_BULK, type BulkAction } from "../../src/shared";
import { isWeb } from "./route";

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

/** The library an app is connected to. `mediaKey` only opens pictures, because it has to be part of their address. */
export interface Connection {
  server: string;
  token: string;
  mediaKey: string;
}

const stored = signal<Connection | null>(null);
export const connection = () => stored();

export async function loadConnection(): Promise<void> {
  const saved = isWeb ? null : await Storage.getItem("connection");
  if (saved) stored.set(JSON.parse(saved) as Connection);
}
export async function setConnection(next: Connection | null): Promise<void> {
  stored.set(next);
  if (next) await Storage.setItem("connection", JSON.stringify(next));
  else await Storage.removeItem("connection");
}

let onSignedOut = () => {};
export const setSignedOutHandler = (handler: () => void) => {
  onSignedOut = handler;
};
export const signedOut = () => onSignedOut();

export async function request<T>(path: string, init: RequestInit = {}, server = stored()?.server ?? ""): Promise<T> {
  const headers = new Headers(init.headers);
  const token = stored()?.token;
  if (token) headers.set("authorization", `Bearer ${token}`);
  let res: Response;
  try {
    res = await fetch(server + path, { ...init, headers });
  } catch {
    throw new ApiError("Can’t reach the server. Check your connection.", 0);
  }
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { error?: string } | null;
    if (res.status === 401 && !path.startsWith("/api/auth/")) onSignedOut();
    throw new ApiError(body?.error ?? `The server answered ${res.status}`, res.status);
  }
  return res.json() as Promise<T>;
}

export const send = <T>(method: string, path: string, body?: unknown, server?: string) =>
  request<T>(
    path,
    { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) },
    server,
  );

export async function bulk(ids: string[], op: BulkAction): Promise<void> {
  for (let i = 0; i < ids.length; i += MAX_BULK) {
    await send("POST", "/api/photos/bulk", { ids: ids.slice(i, i + MAX_BULK), ...op });
  }
}

export const mediaUrl = (id: string, variant: string) => {
  const to = stored();
  return to ? `${to.server}/media/${id}/${variant}?key=${encodeURIComponent(to.mediaKey)}` : `/media/${id}/${variant}`;
};
