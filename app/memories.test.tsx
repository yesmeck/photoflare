import { expect, open, test } from "nsh/test";

const SERVER = "https://library.test";
const photo = (id: string, takenAt: string) => ({
  id, kind: "image", filename: `${id}.jpg`, mime: "image/jpeg", size: 1, width: 40, height: 30, duration: null, takenAt, lat: null, lon: null,
  camera: null, lens: null, exposure: null, description: "", favorite: false, deletedAt: null, tags: [],
});

function start(options: { memories: object[]; photos: object[]; time?: string }) {
  return open("./App.tsx", {
    platform: "android",
    width: 400,
    height: 800,
    clock: { time: new Date(options.time ?? "2026-12-25T12:00:00") },
    storage: { connection: JSON.stringify({ server: SERVER, token: "t", mediaKey: "k" }) },
    modules: { "photoflare-native": { "Device.access": async () => "ask", "Device.defaultFolders": () => [], "Device.name": () => "Test phone" } },
    network: {
      [`${SERVER}/api/session`]: { body: { user: { id: "u", name: "Ada", isAdmin: false } } },
      [`${SERVER}/api/summary`]: { body: { photos: 0, videos: 0, favorites: 0, trash: 0, bytes: 0, tags: [] } },
      [`${SERVER}/api/months*`]: { body: [] },
      [`${SERVER}/api/albums`]: { body: [] },
      [`${SERVER}/api/memories*`]: { body: options.memories },
      [`${SERVER}/api/photos?onThisDay=*`]: { body: { photos: options.photos, nextCursor: null } },
      [`${SERVER}/api/photos?*`]: { body: { photos: [photo("new", "2026-12-01T10:00:00")], nextCursor: null } },
    },
  });
}

test("the library opens with today's date in earlier years", async () => {
  const app = await start({ memories: [{ year: "2023", count: 2, coverId: "a" }], photos: [photo("a", "2023-12-25T10:00:00"), photo("b", "2023-12-25T09:00:00")] });
  await app.waitFor("3 years ago");
  await app.press("See all");
  await app.waitFor("Taken on December 25 in earlier years.");
  expect(app.requests().some((r) => r.url.includes("/api/photos?onThisDay=2026-12-25"))).toBe(true);
});

test("days with nothing leave the library alone and say so on their page", async () => {
  const app = await start({ memories: [], photos: [] });
  await app.waitFor("Library");
  expect(app.shows("On this day")).toBe(false);
  await app.press("id:tab-Albums");
  await app.press("id:place-Memories");
  await app.waitFor("Nothing from this day yet");
});

test("follows the calendar past midnight", async () => {
  const app = await start({ memories: [], photos: [], time: "2026-12-31T23:59:30" });
  await app.waitUntil(() => app.requests().some((r) => r.url.endsWith("/api/memories?date=2026-12-31")));
  await app.clock!.runFor(90_000);
  await app.waitUntil(() => app.requests().some((r) => r.url.endsWith("/api/memories?date=2027-01-01")));
});
