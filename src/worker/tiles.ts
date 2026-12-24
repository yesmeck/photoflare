/**
 * The map's background, fetched for signed-in people from a tile server. Going through here
 * instead of straight from the browser means that server learns which area is looked at but not by whom, and can tell
 * which site is asking, as OpenStreetMap's tile policy demands: https://operations.osmfoundation.org/policies/tiles/
 */
import { HTTPException } from "hono/http-exception";
import { MAX_ZOOM } from "../shared";

/** Optional `vars` in wrangler.jsonc, so not in the generated `Env`. */
type Overrides = { MAP_TILES?: string; MAP_ATTRIBUTION?: string; MAP_CONTACT?: string };

/** `tiles` may name any server of 256-pixel image tiles; empty shows no background. */
export function mapSettings({ MAP_TILES, MAP_ATTRIBUTION, MAP_CONTACT }: Env & Overrides): { tiles: string; attribution: string; contact: string } {
  return {
    tiles: MAP_TILES ?? "https://tile.openstreetmap.org/{z}/{x}/{y}.png",
    attribution: MAP_ATTRIBUTION ?? "© OpenStreetMap contributors",
    contact: MAP_CONTACT ?? "",
  };
}

/** The policy's minimum when a tile doesn't say how long it lasts. */
const WEEK = 7 * 24 * 60 * 60;

export async function serveTile(env: Env, site: string, z: string, x: string, y: string): Promise<Response> {
  const [zoom, column, row] = [z, x, y].map((n) => (/^\d{1,7}$/.test(n) ? Number(n) : NaN)) as [number, number, number];
  const count = 2 ** zoom;
  const { tiles, contact } = mapSettings(env);
  if (!tiles || !(zoom <= MAX_ZOOM && column < count && row < count)) throw new HTTPException(404, { message: "Not found" });

  const url = tiles.replace("{z}", String(zoom)).replace("{x}", String(column)).replace("{y}", String(row));
  const tile = await fetch(url, {
    headers: { "user-agent": `Photoflare (+${contact || site})`, accept: "image/*" },
    signal: AbortSignal.timeout(10_000),
    cf: { cacheEverything: true, cacheTtlByStatus: { "200-299": WEEK, "300-599": 0 } },
  }).catch(() => null);
  const type = tile?.headers.get("content-type") ?? "";
  if (!tile?.ok || !type.startsWith("image/")) {
    await tile?.body?.cancel();
    throw new HTTPException(502, { message: "The map server didn’t answer" });
  }
  const lasts = Number(tile.headers.get("cache-control")?.match(/max-age=(\d+)/)?.[1] ?? 0);
  return new Response(tile.body, {
    headers: {
      "content-type": type,
      "cache-control": `private, max-age=${Math.max(lasts, WEEK)}`,
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; sandbox",
    },
  });
}
