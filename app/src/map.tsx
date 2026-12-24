// Where the photos were taken: a map to drag and zoom, with nearby photos gathered into one picture each.
import { batch, computed, createAnimatedValue, effect, host, Image, openUrl, signal, Text, untracked, View } from "nsh";
import { Button as Press } from "nsh/base";

import { MAX_ZOOM, type Area, type Cluster, type Photo } from "../../src/shared";
import { mediaUrl, request, send } from "./api";
import { plural } from "./format";
import type { Library } from "./library";
import { go, isWeb } from "./route";
import { Button, Empty, Hint, IconButton, TextButton, toast } from "./ui";

// ---- Web Mercator, with the whole world as a square from 0 to 1 ----

export interface Camera { x: number; y: number; zoom: number }
interface Size { width: number; height: number }

const TILE = 256;
const MARKER = 52;
/** Where the projection ends. */
const EDGE = 85.0511;
const worldOf = (zoom: number) => TILE * 2 ** zoom;
const wrap = (x: number) => x - Math.floor(x);

export const xOf = (lon: number) => (lon + 180) / 360;
export function yOf(lat: number): number {
  const phi = (Math.max(-EDGE, Math.min(EDGE, lat)) * Math.PI) / 180;
  return 0.5 - Math.log(Math.tan(Math.PI / 4 + phi / 2)) / (2 * Math.PI);
}
const lonOf = (x: number) => x * 360 - 180;
/** The map's top and bottom stand for everything up to the poles. */
const latOf = (y: number) => (y <= 0 ? 90 : y >= 1 ? -90 : (Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) * 180) / Math.PI);

/** Keeps the zoom in range and the map's top and bottom outside the view. */
export function settle({ x, y, zoom }: Camera, size: Size): Camera {
  const min = Math.max(1, Math.ceil(Math.log2(size.height / TILE)));
  const to = Math.max(min, Math.min(MAX_ZOOM, Math.round(zoom)));
  const half = size.height / 2 / worldOf(to);
  return { x: wrap(x), y: Math.max(half, Math.min(1 - half, y)), zoom: to };
}

/** The closest view that shows the whole area, but not so close that a single photo leaves nothing to recognise. */
export function fit([west, south, east, north]: Area, size: Size): Camera {
  const [left, right, top, bottom] = [xOf(west), xOf(east) + (east < west ? 1 : 0), yOf(north), yOf(south)];
  const room = (px: number, span: number) => Math.log2(Math.max(px - 2 * MARKER, 80) / TILE / Math.max(span, 1e-9));
  const zoom = Math.floor(Math.min(room(size.width, right - left), room(size.height, bottom - top), 14));
  return settle({ x: (left + right) / 2, y: (top + bottom) / 2, zoom }, size);
}

export interface Tile { key: string; path: string; left: number; top: number }

/** The tiles in view and a little around it, and the area they cover, which changes less often than the view. */
export function tilesFor({ x, y, zoom }: Camera, size: Size): { tiles: Tile[]; area: Area } {
  const count = 2 ** zoom;
  const [left, top] = [x * worldOf(zoom) - size.width / 2, y * worldOf(zoom) - size.height / 2];
  const margin = TILE / 4;
  const from = Math.floor((left - margin) / TILE);
  const to = Math.floor((left + size.width + margin) / TILE);
  const upper = Math.max(0, Math.floor((top - margin) / TILE));
  const lower = Math.min(count - 1, Math.floor((top + size.height + margin) / TILE));
  const tiles: Tile[] = [];
  for (let row = upper; row <= lower; row++) {
    for (let column = from; column <= to; column++) {
      tiles.push({
        key: `${zoom}/${column}/${row}`, path: `${zoom}/${((column % count) + count) % count}/${row}`,
        left: Math.round(column * TILE - left), top: Math.round(row * TILE - top),
      });
    }
  }
  const whole = to - from + 1 >= count;
  return {
    tiles,
    area: [whole ? -180 : lonOf(wrap(from / count)), latOf((lower + 1) / count), whole ? 180 : lonOf(wrap((to + 1) / count)), latOf(upper / count)],
  };
}

/** Where the person left the map, for when they come back from a photo. */
let left: { user: string; camera: Camera } | null = null;

export function PhotoMap(props: { lib: Library; bottom: number }) {
  const { lib } = props;
  const size = signal<Size>({ width: 0, height: 0 });
  const camera = signal<Camera | null>(left?.user === lib.user.id ? left.camera : null);
  const clusters = signal<Cluster[]>([]);
  const view = computed(() => (camera() && size().width > 0 ? tilesFor(camera()!, size()) : null));
  const move = (next: Camera) => {
    const to = settle(next, size());
    left = { user: lib.user.id, camera: to };
    camera.set(to);
  };

  effect(() => {
    const [area, ready] = [lib.places()?.area, size().width > 0];
    untracked(() => void (area && ready && move(camera() ?? fit(area, size()))));
  });

  const asked = computed(() => (view() ? `/api/places/clusters?zoom=${camera()!.zoom}&area=${view()!.area.join(",")}` : null));
  effect(() => {
    const path = asked();
    lib.places(); // Read again after a change to the library.
    let live = true;
    // The pictures shown stay until the new ones are known.
    const timer = setTimeout(() => {
      if (path) request<Cluster[]>(path).then((found) => void (live && clusters.set(found)), (err: Error) => void (live && toast(err.message)));
    }, 150);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  });

  // ---- Moving. A drag or pinch moves what is drawn; letting go moves the camera. ----

  const [dx, dy, scale] = [createAnimatedValue(0), createAnimatedValue(0), createAnimatedValue(1)];
  const shift = (x: number, y: number) => {
    const now = camera();
    batch(() => {
      dx.set(0);
      dy.set(0);
      if (now) move({ ...now, x: now.x - x / worldOf(now.zoom), y: now.y - y / worldOf(now.zoom) });
    });
  };
  /** Keeps what is at `at` where it is. */
  const zoomBy = (steps: number, at = { x: size().width / 2, y: size().height / 2 }) => {
    const now = camera();
    if (!now) return;
    const zoom = settle({ ...now, zoom: now.zoom + steps }, size()).zoom;
    const [offX, offY] = [at.x - size().width / 2, at.y - size().height / 2];
    const gain = 1 / worldOf(now.zoom) - 1 / worldOf(zoom);
    move({ x: now.x + offX * gain, y: now.y + offY * gain, zoom });
  };
  let wheel = 0;
  let rested = 0;
  const onWheel = (e: { delta: { y: number }; deltaMode: "points" | "lines"; position: { x: number; y: number } }) => {
    // One zoom step per notch or per stretch of a touchpad, not one per event.
    if (Date.now() - rested < 200) return;
    wheel += e.delta.y * (e.deltaMode === "lines" ? 40 : 1);
    if (Math.abs(wheel) < 60) return;
    zoomBy(wheel < 0 ? 1 : -1, e.position);
    wheel = 0;
    rested = Date.now();
  };

  const markers = computed(() => {
    const now = camera();
    if (!now) return [];
    const world = worldOf(now.zoom);
    return clusters().map((c) => {
      const x = xOf(c.lon) - now.x;
      // The nearest copy of the world.
      return { ...c, left: (x - Math.round(x)) * world + size().width / 2 - MARKER / 2, top: (yOf(c.lat) - now.y) * world + size().height / 2 - MARKER / 2 };
    });
  });
  const open = (c: Cluster) => go(`/map/${c.area.join(",")}${c.count === 1 ? `?photo=${c.coverId}` : ""}`);

  return (
    <If when={lib.places()}>
      <View class="min-h-0 flex-1 gap-2 pt-1" style={{ paddingBottom: props.bottom }}>
        <FillIn lib={lib} />
        <If
          when={lib.places()!.located > 0}
          else={<Empty title="No photos have a location yet" body="Photos show up here when the camera saved where they were taken. Phones only do that when their camera app may use your location." />}
        >
          <View testID="map" accessibilityLabel="Map of your photos" class="min-h-[240px] flex-1 overflow-hidden rounded-xl bg-muted" onLayout={(e) => size.set(e.bounds.size)}>
            <View
              pan={{ x: dx, y: dy }}
              onPanEnd={(e) => shift(e.value?.x ?? e.translation.x, e.value?.y ?? e.translation.y)}
              pinch={{ scale }}
              onPinchEnd={(e) => { scale.set(1); zoomBy(Math.round(Math.log2(e.scale || 1))); }}
              onWheel={onWheel}
              onPress={(e) => void (e.clickCount === 2 && zoomBy(1, e.position))}
              class="absolute inset-0"
            >
              <View class="absolute inset-0" style={{ transform: [{ translateX: dx }, { translateY: dy }, { scale }], pointerEvents: "box-none" }}>
                <Each of={view()?.tiles} key={(t) => t.key}>
                  {(t) => (
                    <Image
                      src={mediaUrl(`tiles/${t().path.slice(0, t().path.lastIndexOf("/"))}`, t().path.slice(t().path.lastIndexOf("/") + 1))}
                      fadeDuration={0}
                      class="pointer-events-none absolute"
                      style={{ left: t().left, top: t().top, width: TILE, height: TILE }}
                    />
                  )}
                </Each>
                <Each of={markers()} key={(m) => m.coverId}>
                  {(m) => (
                    <Press
                      accessibilityLabel={`${plural(m().count, "photo")} taken here`}
                      onPress={() => open(m())}
                      class="absolute rounded-lg border-2 border-white bg-muted shadow-lg active:opacity-80 focus-visible:outline-2 focus-visible:outline-ring"
                      style={{ left: m().left, top: m().top, width: MARKER, height: MARKER, zIndex: 1 + Math.min(8, Math.floor(Math.log2(m().count))) }}
                    >
                      <Image src={mediaUrl(m().coverId, "thumb")} class="h-full w-full rounded-md" />
                      <If when={m().count > 1}>
                        <View class="absolute -right-2 -top-2 min-w-6 items-center rounded-full bg-primary px-1.5 py-0.5">
                          <Text class="text-[12px] font-semibold text-primary-foreground">{m().count.toLocaleString()}</Text>
                        </View>
                      </If>
                    </Press>
                  )}
                </Each>
              </View>
            </View>
            <View class="absolute right-3 top-3 overflow-hidden rounded-lg bg-card shadow-lg">
              <IconButton icon="plus" label="Zoom in" onPress={() => zoomBy(1)} />
              <IconButton icon="minus" label="Zoom out" onPress={() => zoomBy(-1)} />
              <IconButton icon="fit" label="Show all photos" onPress={() => void (lib.places()?.area && move(fit(lib.places()!.area!, size())))} />
            </View>
            <View class="absolute bottom-0 right-0 rounded-tl-md bg-card/90 px-2 py-0.5">
              <Text role="link" onPress={() => void openUrl("https://www.openstreetmap.org/copyright")} class="text-[12px] text-card-foreground">{lib.places()?.attribution ?? ""}</Text>
            </View>
          </View>
        </If>
      </View>
    </If>
  );
}

// ---- Locations of photos from before the app read them ----

type Unread = Pick<Photo, "id" | "mime" | "size">;

/**
 * The page's own code reads the files, a few at a time. Each is noted on the server as it is done, so closing the page
 * loses nothing. One that fails is passed over and offered again the next time.
 */
export async function fillIn(live: () => boolean, onEach: (result: "found" | "none" | "failed") => void): Promise<void> {
  for (let after = ""; live(); ) {
    const list = await request<Unread[]>(`/api/places/unread?after=${after}`);
    if (!list.length) return;
    after = list.at(-1)!.id;
    const work = async () => {
      for (let item = list.shift(); item && live(); item = list.shift()) {
        try {
          const place = (await host.call("place.read", { url: mediaUrl(item.id, "original"), mime: item.mime, size: item.size }, { timeout: 0 })) as { lat: number; lon: number } | null;
          await send("PUT", `/api/places/${item.id}`, place ?? {});
          onEach(place ? "found" : "none");
        } catch {
          onEach("failed");
        }
      }
    };
    await Promise.all([work(), work(), work()]);
  }
}

function FillIn(props: { lib: Library }) {
  const { lib } = props;
  const progress = signal<{ total: number; done: number; found: number; failed: number } | null>(null);
  let run = 0;
  effect(() => () => void run++);
  const start = async () => {
    const mine = ++run;
    progress.set({ total: lib.places()?.unread ?? 0, done: 0, found: 0, failed: 0 });
    try {
      await fillIn(() => mine === run, (result) => {
        const now = progress();
        if (mine === run && now) progress.set({ ...now, done: now.done + 1, found: now.found + Number(result === "found"), failed: now.failed + Number(result === "failed") });
      });
    } catch (err) {
      toast((err as Error).message);
    }
    if (mine !== run) return;
    stop();
  };
  const stop = () => {
    run++;
    const { found = 0, failed = 0 } = progress() ?? {};
    progress.set(null);
    toast([`Found ${plural(found, "location")}`, failed && `${plural(failed, "file")} couldn’t be read`].filter(Boolean).join(", "));
    lib.recount();
  };
  return (
    <If when={isWeb && (progress() || (lib.places()?.unread ?? 0) > 0)}>
      <View class="flex-row flex-wrap items-center gap-x-3 gap-y-1">
        <If
          when={progress()}
          else={
            <>
              <View class="shrink"><Hint>{`${plural(lib.places()!.unread, "item")} without a location may have one in the file.`}</Hint></View>
              <Button testID="fill-in" label="Look for locations" onPress={() => void start()} />
            </>
          }
        >
          <Hint>{`Looked at ${progress()?.done ?? 0} of ${progress()?.total ?? 0}, ${progress()?.found ?? 0} found`}</Hint>
          <TextButton label="Stop" onPress={stop} />
        </If>
      </View>
    </If>
  );
}
