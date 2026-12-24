// Where the person is, as a path: the address bar in a browser, a stack of the app's own elsewhere.
import { host, platform, signal, UrlScheme } from "nsh";

export const isWeb = platform.os === "web";

const pathOf = (address: string | null) => {
  if (!address) return "/";
  const url = new URL(address, "https://app.invalid");
  return url.pathname + url.search;
};

const current = signal(isWeb ? pathOf(UrlScheme.url()) : "/");
/** Pages gone through to get here; in a browser only their number matters. */
const past: string[] = [];

export const route = () => new URL(current(), "https://app.invalid");

export function go(path: string, options: { replace?: boolean } = {}) {
  if (path === current()) return;
  if (!options.replace) past.push(current());
  if (isWeb) UrlScheme.setUrl(path, { history: options.replace ? "replace" : "push" });
  current.set(path);
}

/** Back to where the person came from, or to `fallback` when they started here. */
export function back(fallback = "/") {
  if (past.length === 0) return go(fallback, { replace: true });
  if (isWeb) void host.call("back");
  else current.set(past.pop()!);
}
export const canGoBack = () => past.length > 0;

/** Starts over, for another account. */
export function restart() {
  past.length = 0;
  go("/", { replace: true });
}

/** The current path with some of its query changed; `null` removes a part. */
export function withQuery(changes: Record<string, string | null>): string {
  const url = route();
  for (const [key, value] of Object.entries(changes)) {
    if (value === null) url.searchParams.delete(key);
    else url.searchParams.set(key, value);
  }
  return url.pathname + url.search;
}

if (isWeb) {
  const follow = (e: { url: string }) => current.set(pathOf(e.url));
  UrlScheme.on("change", (e) => {
    if (e.reason === "back") past.pop();
    follow(e);
  });
  UrlScheme.on("open", follow);
}
