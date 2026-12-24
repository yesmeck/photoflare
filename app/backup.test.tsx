import { expect, open, test } from "nsh/test";

// Nothing may be removed from a device unless the server has just confirmed that it holds the original.

const SERVER = "https://library.test";
const ITEMS = ["safe", "missing", "edited", "locked", "new"].map((id) => ({
  id, rev: "1", name: `${id}.jpg`, size: 1000, time: "2024-05-01T10:00:00", video: false, removable: id !== "locked",
}));

function start(options: { stored?: string[]; edited?: string } = {}) {
  const removed: { id: string; rev: string }[][] = [];
  const uploaded: string[] = [];
  let items = [...ITEMS];
  const app = open("./App.tsx", {
    platform: "android",
    width: 400,
    height: 900,
    storage: {
      connection: JSON.stringify({ server: SERVER, token: "t", mediaKey: "k" }),
      backup: JSON.stringify({ auto: false, wifiOnly: false, folders: [] }),
    },
    network: {
      [`${SERVER}/api/session`]: { body: { user: { id: "u", name: "Ada", isAdmin: true } } },
      [`${SERVER}/api/summary`]: { body: { photos: 0, videos: 0, favorites: 0, trash: 0, bytes: 0, tags: [] } },
      [`${SERVER}/api/months*`]: { body: [] },
      [`${SERVER}/api/albums`]: { body: [] },
      [`${SERVER}/api/photos?*`]: { body: { photos: [], next: null } },
      [`POST ${SERVER}/api/photos/stored`]: () => ({ body: { stored: options.stored ?? [] } }),
    },
    modules: {
      "photoflare-native": {
        "Device.access": async () => "full",
        "Device.requestAccess": async () => "full",
        "Device.defaultFolders": () => [],
        "Device.name": () => "Test phone",
        "Device.thumbnail": async () => "",
        "Device.list": async () => items,
        "Device.upload": async (_server: string, _token: string, id: string) => {
          if (id === "new") throw new Error("This picture can’t be read");
          uploaded.push(id);
          return { id: `online-${id}`, duplicate: false, trashed: false, hashes: [`hash-${id}`], size: 1000 };
        },
        "Device.remove": async (list: { id: string; rev: string }[]) => {
          removed.push(list);
          // The device leaves out what changed since it was listed, as the real one does.
          const gone = list.map((item) => item.id).filter((id) => id !== options.edited);
          items = items.map((item) => (item.id === options.edited ? { ...item, rev: "2" } : item));
          items = items.filter((item) => !gone.includes(item.id));
          return gone;
        },
      },
    },
  });
  return { app, removed, uploaded };
}

async function backedUp(options: Parameters<typeof start>[0]) {
  const { app: opening, ...seen } = start(options);
  const app = await opening;
  await app.press("Back up");
  await app.waitFor("5 items to back up");
  await app.press("Back up now");
  await app.waitFor("1 item couldn’t be backed up");
  return { app, ...seen };
}

test("backs up everything and says what failed", async () => {
  const { app, uploaded } = await backedUp({});
  expect(uploaded.sort()).toEqual(["edited", "locked", "missing", "safe"]);
  expect(app.shows("new.jpg: This picture can’t be read")).toBe(true);
});

test("removes only what the server confirms and the device allows", async () => {
  const { app, removed } = await backedUp({ stored: ["hash-safe", "hash-locked"] });
  await app.press("Remove backed-up items");
  await app.waitFor("Remove 1 item (1.0 KB) from this phone?");
  await app.press("Delete now");
  await app.waitFor("1 item removed from this phone");
  expect(removed).toEqual([[{ id: "safe", rev: "1" }]]);
});

test("removes nothing when the server confirms nothing", async () => {
  const { app, removed } = await backedUp({ stored: [] });
  await app.press("Remove backed-up items");
  await app.waitFor("The server couldn’t confirm any of them, so nothing was removed.");
  expect(removed).toEqual([]);
});

test("removes nothing when the person cancels", async () => {
  const { app, removed } = await backedUp({ stored: ["hash-safe"] });
  await app.press("Remove backed-up items");
  await app.waitFor("Remove 1 item (1.0 KB) from this phone?");
  await app.press("Cancel");
  expect(removed).toEqual([]);
});

test("looks again at an item that changed just before it was to go", async () => {
  const { app, uploaded } = await backedUp({ stored: ["hash-safe", "hash-edited"], edited: "edited" });
  await app.press("Remove backed-up items");
  await app.waitFor("Remove 2 items (2.0 KB) from this phone?");
  await app.press("Delete now");
  await app.waitFor("1 item removed from this phone");
  // It counts as not backed up now, so it goes up again.
  await app.waitUntil(() => uploaded.filter((id) => id === "edited").length === 2);
});
