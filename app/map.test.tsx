import { expect, open, test } from "nsh/test";

import { fit, settle, tilesFor, xOf, yOf } from "./src/map";

const SERVER = "https://library.test";
const near = (a: number, b: number) => expect(Math.abs(a - b)).toBeLessThan(1e-6);
const size = { width: 400, height: 600 };

test("projects like the tiles do", () => {
  near(xOf(0), 0.5);
  near(yOf(0), 0.5);
  near(yOf(85.0511287798), 0);
  // Stockholm is in tile 10/563/301.
  expect([Math.floor(xOf(18.07) * 1024), Math.floor(yOf(59.33) * 1024)]).toEqual([563, 301]);
  expect(Number.isFinite(yOf(90)) && Number.isFinite(yOf(-90))).toBe(true);
});

test("a camera stays on the map, and one photo isn't shown from the closest possible", () => {
  expect(settle({ x: 1.25, y: 0, zoom: 99 }, size)).toMatchObject({ x: 0.25, zoom: 19 });
  expect(settle({ x: 0.5, y: 0.5, zoom: -3 }, size).zoom).toBe(2);
  expect(fit([18, 59, 18, 59], size).zoom).toBe(14);
  // Fiji to Samoa is a short way across the 180th meridian, not around the world.
  const pacific = fit([178, -18, -172, -13], size);
  expect(pacific.zoom).toBeGreaterThan(4);
  near(pacific.x, xOf(-177));
});

test("asks for tiles that exist, and few of them", () => {
  const { tiles, area } = tilesFor({ x: 0.999, y: 0.5, zoom: 5 }, size);
  expect(tiles.length).toBeLessThan(21);
  for (const { path } of tiles) {
    const [, x = -1, y = -1] = path.split("/").map(Number);
    expect(x >= 0 && x < 32 && y >= 0 && y < 32).toBe(true);
  }
  expect(area[0]).toBeGreaterThan(area[2]); // reaches across the 180th meridian
  expect(tilesFor({ x: 0.5, y: 0.5, zoom: 1 }, { width: 900, height: 512 }).area).toEqual([-180, -90, 180, 90]);
});

function start(places: { located: number; area: number[] | null; unread: number }, clusters: object[] = []) {
  return open("./App.tsx", {
    platform: "android",
    width: 400,
    height: 800,
    storage: { connection: JSON.stringify({ server: SERVER, token: "t", mediaKey: "k" }) },
    modules: { "photoflare-native": { "Device.access": async () => "ask", "Device.defaultFolders": () => [], "Device.name": () => "Test phone" } },
    network: {
      [`${SERVER}/api/session`]: { body: { user: { id: "u", name: "Ada", isAdmin: false } } },
      [`${SERVER}/api/summary`]: { body: { photos: 0, videos: 0, favorites: 0, trash: 0, bytes: 0, tags: [] } },
      [`${SERVER}/api/months*`]: { body: [{ month: "2024-01", count: 450 }] },
      [`${SERVER}/api/albums`]: { body: [] },
      [`${SERVER}/api/memories*`]: { body: [] },
      [`${SERVER}/api/places`]: { body: { attribution: "© Map makers", ...places } },
      [`${SERVER}/api/places/clusters*`]: { body: clusters },
      [`${SERVER}/api/photos?*`]: { body: { photos: [], nextCursor: null } },
    },
  });
}

test("opens on all photos, and a crowded place opens as a list", async () => {
  const app = await start({ located: 450, area: [18, 59, 18, 59], unread: 0 }, [{ lat: 59, lon: 18, count: 450, coverId: "c", area: [18, 59, 18, 59] }]);
  await app.press("id:tab-Albums");
  await app.press("id:place-Map");
  await app.waitFor("450");
  expect(app.shows("© Map makers")).toBe(true);
  expect(app.requests().filter((r) => r.url.includes("/clusters?")).every((r) => r.url.includes("zoom=14&"))).toBe(true);
  await app.press("Zoom in");
  await app.waitUntil(() => app.requests().some((r) => r.url.includes("zoom=15&")));
  await app.press("450 photos taken here");
  await app.waitFor("Taken here");
  expect(app.requests().some((r) => r.url.includes("/api/photos?area=18%2C59%2C18%2C59"))).toBe(true);
});

test("says so when no photo has a location", async () => {
  const app = await start({ located: 0, area: null, unread: 3 });
  await app.press("id:tab-Albums");
  await app.press("id:place-Map");
  await app.waitFor("No photos have a location yet");
  expect(app.requests().some((r) => r.url.includes("/clusters?"))).toBe(false);
});
