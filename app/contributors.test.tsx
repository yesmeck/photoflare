import { expect, open, test } from "nsh/test";

// Someone else's photo in a shared album can be looked at; only one's own can be changed.

const SERVER = "https://library.test";
const photo = (id: string, addedBy: string | null) => ({
  id, kind: "image", filename: addedBy ? "" : `${id}.jpg`, mime: addedBy ? "" : "image/jpeg", size: 1, width: 40, height: 30, duration: null,
  takenAt: addedBy ? "2024-05-02T10:00:00" : "2024-05-01T10:00:00", lat: null, lon: null, camera: null, lens: null, exposure: null,
  description: "", favorite: false, deletedAt: null, tags: [], addedBy,
});

async function album(owner: string | null) {
  const sent: unknown[] = [];
  const app = await open("./App.tsx", {
    platform: "android",
    width: 400,
    height: 900,
    locale: "en-US",
    storage: { connection: JSON.stringify({ server: SERVER, token: "t", mediaKey: "k" }) },
    network: {
      [`${SERVER}/api/session`]: { body: { user: { id: "u", name: "Ada", isAdmin: false } } },
      [`${SERVER}/api/summary`]: { body: { photos: 1, videos: 0, favorites: 0, trash: 0, bytes: 0, tags: [] } },
      [`${SERVER}/api/months*`]: { body: [{ month: "2024-05", count: 2 }] },
      [`${SERVER}/api/albums`]: { body: [{ id: "al", title: "Trip", shareToken: null, viaLink: false, count: 2, coverId: null, owner, contributors: 1 }] },
      [`${SERVER}/api/albums/al/people`]: { body: { contributors: [{ id: "b", name: "Bob", photos: 1 }], invites: [] } },
      [`${SERVER}/api/photos?*`]: { body: { photos: [photo("theirs", "Bob"), photo("mine", null)], nextCursor: null } },
      [`POST ${SERVER}/api/photos/bulk`]: (request: { body?: unknown }) => {
        sent.push(request.body);
        return { body: { ok: true } };
      },
    },
    modules: {
      "photoflare-native": {
        "Device.access": async () => "none", "Device.defaultFolders": () => [], "Device.name": () => "Test phone",
        "Device.thumbnail": async () => "", "Device.list": async () => [],
      },
    },
  });
  await app.press("Albums");
  await app.press("Trip");
  await app.waitFor("Photo from Thu, May 2, 2024, 10:00");
  return { app, sent };
}

test("a contributor can only look at someone else's photo", async () => {
  const { app } = await album("Cleo");
  expect(app.shows("Leave album")).toBe(true);
  expect(app.shows("Delete album")).toBe(false);
  await app.press("Photo from Thu, May 2, 2024, 10:00");
  await app.waitFor("Added by Bob");
  for (const label of ["Move to trash", "Favorite", "Details", "Remove from album"]) expect(app.shows(label)).toBe(false);
  await app.press("Close");
  await app.press("Photo from Wed, May 1, 2024, 10:00");
  await app.waitFor("Remove from album");
  for (const label of ["Move to trash", "Favorite", "Details"]) expect(app.shows(label)).toBe(true);
});

test("the owner can take someone else's photo out of the album, and nothing more", async () => {
  const { app, sent } = await album(null);
  expect(app.shows("Delete album")).toBe(true);
  await app.press("Photo from Thu, May 2, 2024, 10:00");
  await app.waitFor("Added by Bob");
  expect(app.shows("Move to trash")).toBe(false);
  await app.press("Remove from album");
  await app.waitUntil(() => sent.length === 1);
  expect(JSON.stringify(sent[0])).toContain("album-remove");
});
