import { MAX_BULK, type BulkAction } from "../shared";

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

let onSignedOut = () => {};
export const setSignedOutHandler = (handler: () => void) => {
  onSignedOut = handler;
};

export async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, init);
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

export const send = <T>(method: string, path: string, body?: unknown) =>
  request<T>(path, {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

export async function bulk(ids: string[], op: BulkAction): Promise<void> {
  for (let i = 0; i < ids.length; i += MAX_BULK) {
    await send("POST", "/api/photos/bulk", { ids: ids.slice(i, i + MAX_BULK), ...op });
  }
}

export const mediaUrl = (id: string, variant: string) => `/media/${id}/${variant}`;
