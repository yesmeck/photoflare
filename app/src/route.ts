// Where the person is, as a path: the address bar in a browser, a stack of the app's own elsewhere.
import { host, platform, signal, UrlScheme } from "nsh";
import { BackHandler } from "nsh/mobile";

export const isWeb = platform.os === "web";

/** What only a browser's page knows: its own address, and whether there's a pointer that can hover. */
export const page = signal({ origin: "", hover: platform.desktop });
if (isWeb) void host.call("page").then((found) => page.set(found as { origin: string; hover: boolean }));

const pathOf = (address: string | null) => {
  if (!address) return "/";
  const url = new URL(address, "https://app.invalid");
  return url.pathname + url.search;
};

const current = signal(isWeb ? pathOf(UrlScheme.url()) : "/");
/** Pages gone through to get here; in a browser only their number matters. */
const past: string[] = [];

export const route = () => new URL(current(), "https://app.invalid");

/** Where someone is about to add a passkey, on the page an address of this library sends them to. */
export const movingTo = () => (isWeb && route().pathname === "/move" ? route().searchParams.get("to") : null);
export const movePath = (to: string) => `/move?to=${encodeURIComponent(to)}`;
export const hostOf = (address: string) => (URL.canParse(address) ? new URL(address).host : address);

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

/** Android's back button or gesture; `true` keeps the app from closing. The latest listener is asked first. */
export function onBackButton(listener: () => boolean) {
  if (platform.os === "android") BackHandler.on("press", listener);
}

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
