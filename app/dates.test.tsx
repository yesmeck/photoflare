import { expect, open, test } from "nsh/test";

// Photos without a date come last under their own heading, a guess is never shown as the real date, and the page that
// corrects dates changes only what was shown and left ticked.

const SERVER = "https://library.test";
const photo = (id: string, takenAt: string, dateFrom?: string) => ({
  id, kind: "image", filename: id, mime: "image/jpeg", size: 1, width: 400, height: 300, duration: null, takenAt, dateFrom, lat: null, lon: null,
  camera: null, lens: null, exposure: null, description: "", favorite: false, deletedAt: null, tags: [], addedBy: null,
});
const BUCKET = "2025-10-19T02:02:03";
const PHOTOS = [
  photo("camera.jpg", "2024-05-01T10:00:00"), photo("IMG_20190501_123456.jpg", "2019-05-01T12:34:56", "name"), photo("scan.jpg", "2018-03-02T08:00:00", "file"),
  photo("6.gif", BUCKET, "none"), photo("7.gif", "2025-10-20T02:02:03", "none"),
];
const CHANGES = [
  { id: "a", filename: "6.gif", from: BUCKET, to: null }, { id: "b", filename: "7.gif", from: BUCKET, to: null },
  { id: "c", filename: "IMG_20190501_123456.jpg", from: BUCKET, to: "2019-05-01T12:34:56" },
];

async function start() {
  const sent: { path: string; body: any }[] = [];
  let waiting = CHANGES;
  let redated = 0;
  const body = (request: { body?: unknown }) => (typeof request.body === "string" ? JSON.parse(request.body) : request.body);
  const app = await open("./App.tsx", {
    platform: "android",
    width: 400,
    height: 1600,
    clock: { time: new Date("2026-12-26T12:00:00") },
    storage: { connection: JSON.stringify({ server: SERVER, token: "t", mediaKey: "k" }) },
    modules: { "photoflare-native": { "Device.access": async () => "ask", "Device.defaultFolders": () => [], "Device.name": () => "Test phone" } },
    network: {
      [`${SERVER}/api/session`]: { body: { user: { id: "u", name: "Ada", isAdmin: false } } },
      [`${SERVER}/api/summary`]: { body: { photos: 5, videos: 0, favorites: 0, trash: 0, bytes: 0, tags: [] } },
      [`${SERVER}/api/months*`]: { body: [{ month: "2024-05", count: 1 }, { month: "2019-05", count: 1 }, { month: "2018-03", count: 1 }, { month: "", count: 2 }] },
      [`${SERVER}/api/albums`]: { body: [] },
      [`${SERVER}/api/memories*`]: { body: [] },
      [`${SERVER}/api/photos?*`]: { body: { photos: PHOTOS, nextCursor: null } },
      [`PATCH ${SERVER}/api/photos/*`]: (request: { url: string; body?: unknown }) => {
        sent.push({ path: request.url.split("/").at(-1)!, body: body(request) });
        return { body: {} };
      },
      [`${SERVER}/api/dates/count`]: () => ({ body: { unsure: waiting.length, redated } }),
      [`${SERVER}/api/dates?after=`]: () => ({ body: { changes: waiting.slice(0, 2), next: waiting.length > 2 ? "b" : null } }),
      [`${SERVER}/api/dates?after=b`]: () => ({ body: { changes: waiting.slice(2), next: null } }),
      [`POST ${SERVER}/api/dates`]: (request: { body?: unknown }) => {
        const { changes } = body(request);
        sent.push({ path: "dates", body: changes });
        waiting = waiting.filter((c) => !changes.some((d: { id: string }) => d.id === c.id));
        redated = changes.length;
        return { body: { changed: changes.length } };
      },
      [`POST ${SERVER}/api/dates/undo`]: () => {
        sent.push({ path: "undo", body: null });
        waiting = CHANGES;
        redated = 0;
        return { body: { left: 0 } };
      },
    },
  });
  return { app, sent };
}

test("photos without a date are one group at the end, whatever time their file had", async () => {
  const { app } = await start();
  await app.waitFor("No date");
  expect(app.shows("Sun, October 19, 2025")).toBe(false);
  expect(app.shows("Wed, May 1, 2024")).toBe(true);
  await app.press("Jump to a month");
  await app.waitFor("March 2018");
  await app.press("No date");
  await app.waitFor("Only photos without a date.");
  expect(app.requests().some((r) => r.url.includes("/api/photos?") && r.url.includes("before=0"))).toBe(true);
});

test("details say which dates are guesses, and take someone's word for them", async () => {
  const { app, sent } = await start();
  await app.waitFor("No date");
  await app.press("Photo perhaps from Fri, March 2, 2018");
  await app.press("Details");
  await app.waitFor("The file doesn’t say when it was taken. This is when it was last changed.");
  await app.press("id:date-right");
  await app.waitUntil(() => !app.shows("This date is right"));
  expect(sent).toEqual([{ path: "scan.jpg", body: { takenAt: "2018-03-02T08:00:00" } }]);
  await app.press("Close");
  await app.press("Photo without a date >> nth=0");
  await app.waitFor("The file doesn’t say when it was taken. Write the date here if you know it, like 2024-05-01 18:30.");
  expect(app.shows("This date is right")).toBe(false);
});

test("corrects only what was shown and left ticked, after asking, and undoes it", async () => {
  const { app, sent } = await start();
  await app.press("id:tab-Account");
  await app.waitFor("3 photos may have a wrong date, because their files don’t say when they were taken.");
  await app.press("id:dates");
  await app.waitFor("Change 3 dates");
  expect(app.shows("New: Wed, May 1, 2019")).toBe(true);
  await app.press("Change the date of 7.gif");
  await app.press("Change 2 dates");
  await app.waitFor("1 photo will get the date in its name, and 1 photo will go to the end of the library, under “No date”. The files stay as they are, and you can undo this here.");
  expect(sent).toEqual([]);
  await app.press("Change dates");
  await app.waitFor("2 dates changed here before.");
  expect(sent).toEqual([{ path: "dates", body: CHANGES.filter((c) => c.id !== "b").sort((a, b) => (a.id < b.id ? -1 : 1)).map(({ id, from, to }) => ({ id, from, to })) }]);
  expect(app.shows("6.gif")).toBe(false);
  expect(app.shows("7.gif")).toBe(true);
  await app.press("id:undo-dates");
  await app.waitFor("Undo 2 date changes?");
  await app.press("Undo >> nth=0");
  await app.waitFor("6.gif");
  expect(sent.at(-1)!.path).toBe("undo");
});
