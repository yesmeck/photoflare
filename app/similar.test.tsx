import { expect, open, test } from "nsh/test";

// The page may only ever remove what the person selected.

const SERVER = "https://library.test";
const photo = (id: string, width: number) => ({
  id, kind: "image", filename: `${id}.jpg`, mime: "image/jpeg", size: width * 100, width, height: width, duration: null, takenAt: "2024-05-01T10:00:00",
  lat: null, lon: null, camera: null, lens: null, exposure: null, description: "", favorite: false, deletedAt: null, tags: [], addedBy: null,
});
const GROUPS = [
  { id: "g1", count: 3, photos: [photo("large", 4000), photo("medium", 1000), photo("small", 500)] },
  { id: "g2", count: 2, photos: [photo("one", 4000), photo("two", 1000)] },
];

async function start(options: { groups?: object[]; unchecked?: string[]; fail?: string } = {}) {
  let unchecked = options.unchecked ?? [];
  const sent: { path: string; body: any }[] = [];
  const take = (path: string) => (request: { body?: unknown }) => {
    const body = typeof request.body === "string" ? JSON.parse(request.body) : request.body;
    sent.push({ path, body });
    if (path === "fingerprints") unchecked = unchecked.filter((id) => !body.fingerprints.some((f: { id: string }) => f.id === id));
    return { body: { ok: true } };
  };
  const app = await open("./App.tsx", {
    platform: "android",
    width: 400,
    height: 1600,
    storage: { connection: JSON.stringify({ server: SERVER, token: "t", mediaKey: "k" }) },
    modules: {
      "photoflare-native": {
        "Device.access": async () => "ask", "Device.defaultFolders": () => [], "Device.name": () => "Test phone",
        "Device.fingerprint": async (_server: string, _token: string, id: string) => {
          if (id === options.fail) throw new Error("offline");
          return id === "blank" ? "" : "93a5c17e60d2b48f";
        },
      },
    },
    network: {
      [`${SERVER}/api/session`]: { body: { user: { id: "u", name: "Ada", isAdmin: false } } },
      [`${SERVER}/api/summary`]: { body: { photos: 5, videos: 0, favorites: 0, trash: 0, bytes: 0, tags: [] } },
      [`${SERVER}/api/months*`]: { body: [] },
      [`${SERVER}/api/albums`]: { body: [] },
      [`${SERVER}/api/memories*`]: { body: [] },
      [`${SERVER}/api/photos?*`]: { body: { photos: [], nextCursor: null } },
      [`${SERVER}/api/similar/count`]: { body: { count: 2 } },
      [`${SERVER}/api/similar/unchecked`]: () => ({ body: { ids: [...unchecked], nextCursor: null, total: unchecked.length } }),
      [`${SERVER}/api/similar`]: { body: { photos: options.groups ?? GROUPS, nextCursor: null } },
      [`POST ${SERVER}/api/photos/bulk`]: take("bulk"),
      [`POST ${SERVER}/api/similar/fingerprints`]: take("fingerprints"),
      [`PATCH ${SERVER}/api/similar/g1`]: take("g1"),
    },
  });
  await app.press("id:tab-Albums");
  await app.press("id:place-Similar photos");
  return { app, sent };
}

test("trashes only what was selected, and a group of one is gone", async () => {
  const { app, sent } = await start();
  await app.waitFor("3 similar photos");
  expect(app.shows("4000 × 4000, 400 KB")).toBe(true);
  expect(sent).toEqual([]);
  await app.press("Select smaller >> nth=0");
  await app.waitFor("2 selected");
  await app.press("Select small.jpg");
  await app.waitFor("1 selected");
  await app.press("Move to trash");
  await app.waitFor("1 item moved to trash");
  expect(sent).toEqual([{ path: "bulk", body: { ids: ["medium"], action: "trash" } }]);
  // Two are left, so they stay side by side.
  expect(app.shows("small.jpg")).toBe(true);
  await app.press("Select small.jpg");
  await app.press("Move to trash");
  await app.waitUntil(() => !app.shows("large.jpg"));
  expect(app.shows("one.jpg")).toBe(true);
});

test("keeping a group takes it off the page and touches no photo", async () => {
  const { app, sent } = await start();
  await app.waitFor("3 similar photos");
  await app.press("Keep all >> nth=0");
  await app.waitFor("Kept all 3");
  expect(app.shows("large.jpg")).toBe(false);
  expect(app.shows("one.jpg")).toBe(true);
  expect(sent).toEqual([{ path: "g1", body: { kept: true } }]);
});

test("compares older photos in small requests and passes over one that fails", async () => {
  const unchecked = [...Array.from({ length: 12 }, (_, i) => `p${i}`), "blank", "broken"];
  const { app, sent } = await start({ groups: [], unchecked, fail: "broken" });
  await app.waitFor("14 photos not compared yet.");
  expect(app.shows("Nothing to go through")).toBe(true);
  expect(sent).toEqual([]);
  await app.press("Compare now");
  await app.waitFor("1 photo couldn’t be checked");
  await app.waitFor("1 photo not compared yet.");
  expect(sent.map((s) => s.body.fingerprints.length)).toEqual([10, 3]);
  expect(sent[1]!.body.fingerprints[2]).toEqual({ id: "blank", bits: null });
});
