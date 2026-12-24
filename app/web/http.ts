import { DAILY_LIMIT } from "../../src/shared";

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
  ) {
    super(message);
  }
}

/** The answer, once it is known to be a good one. */
export async function open(path: string, init?: RequestInit): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(path, init);
  } catch {
    throw new ApiError("Can’t reach the server. Check your connection.", 0);
  }
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    let body: { error?: string; code?: string } | null = null;
    try {
      body = JSON.parse(text) as typeof body;
    } catch {
      // Cloudflare's own page, sent instead of the Worker's answer. 1027: out of requests for today.
      if (/\b1027\b/.test(text)) body = { error: "The free plan’s daily request limit is used up. It starts again at 00:00 UTC.", code: DAILY_LIMIT };
    }
    throw new ApiError(body?.error ?? `The server answered ${res.status}`, res.status, body?.code);
  }
  return res;
}

export async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await open(path, init);
  return res.json().catch(() => {
    throw new ApiError("The server’s answer makes no sense", 502);
  }) as Promise<T>;
}

export const send = <T>(method: string, path: string, body?: unknown) =>
  request<T>(path, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
