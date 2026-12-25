import { expect, open, test } from "nsh/test";

const SERVER = "https://library.test";

function start(options: { platform: "linux" | "android" | "ios"; package?: string; downloaded?: string; refused?: boolean; backingUp?: Promise<void>; downloading?: Promise<void>; app?: { version: string; shell: boolean; canInstall: boolean }; fails?: boolean }) {
  const calls: string[] = [];
  const app = open("./App.tsx", {
    platform: options.platform,
    width: 1000,
    height: 900,
    storage: {
      connection: JSON.stringify({ server: SERVER, token: "t", mediaKey: "k" }),
      backup: JSON.stringify({ auto: false, wifiOnly: false, folders: ["/photos"] }),
      ...(options.downloaded && { update: options.downloaded }),
    },
    network: {
      [`${SERVER}/api/session`]: { body: { user: { id: "u", name: "Ada", isAdmin: true } } },
      [`${SERVER}/api/summary`]: { body: { photos: 0, videos: 0, favorites: 0, trash: 0, bytes: 0, tags: [] } },
      [`${SERVER}/api/months*`]: { body: [] },
      [`${SERVER}/api/albums`]: { body: [] },
      [`${SERVER}/api/photos?*`]: { body: { photos: [], next: null } },
    },
    modules: {
      "photoflare-native": {
        "Device.access": async () => "full", "Device.defaultFolders": [], "Device.name": "Test",
        "Device.list": async () => (options.backingUp ? [{ id: "a", rev: "1", name: "a.jpg", size: 1, time: "2024-05-01T10:00:00", video: false, removable: true }] : []),
        "Device.thumbnail": async () => "",
        "Device.upload": async () => {
          calls.push("back up");
          await options.backingUp;
          return { id: "o", duplicate: false, trashed: false, hashes: ["h"], size: 1 };
        },
      },
      "nsh/updater": {
        runningPackage: null,
        shellInfo: { version: "1.0.0", build: 1, nshVersion: "0.9.0", packages: true },
        checkForPackage: async () => {
          calls.push("check");
          if (options.fails) throw new Error("offline");
          return options.package ? { version: options.package, build: 2 } : null;
        },
        downloadPackage: async () => {
          if (options.refused) throw new Error("package refused: the signature does not verify");
          calls.push("download package");
        },
        restartToPackage: async () => void calls.push("restart"),
        checkForUpdate: async () => (options.app ? { ...options.app, url: "https://github.com/download" } : null),
        downloadUpdate: async () => {
          calls.push("download app");
          await options.downloading;
        },
        installAndRestart: async () => void calls.push("install app"),
      },
    },
  });
  return app.then((app) => ({ app, calls }));
}

test("a desktop fetches new code by itself and offers a restart", async () => {
  const { app, calls } = await start({ platform: "linux", package: "1.0.1" });
  await app.waitFor("Photoflare 1.0.1 is ready");
  expect(calls).toEqual(["check", "download package"]);
  await app.press("Restart");
  await app.waitUntil(() => calls.includes("restart"));
});

test("a phone fetches new code without interrupting", async () => {
  const { app, calls } = await start({ platform: "android", package: "1.0.1" });
  await app.waitUntil(() => calls.includes("download package"));
  await app.press("Account: Ada");
  await app.waitFor("Version 1.0.1 is downloaded and starts next time you open the app.");
  expect(app.texts().includes("Restart")).toBe(false);
});

test("a desktop replaces the whole app when its native code is too old", async () => {
  const { app, calls } = await start({ platform: "linux", app: { version: "2.0.0", shell: false, canInstall: true } });
  await app.waitFor("Photoflare 2.0.0 is available");
  await app.press("Install and restart");
  await app.waitUntil(() => calls.includes("install app"));
  expect(calls).toEqual(["check", "download app", "install app"]);
});

test("a failed check stays quiet until someone asks", async () => {
  const { app, calls } = await start({ platform: "linux", fails: true });
  await app.waitUntil(() => calls.length === 1);
  await app.press("Account: Ada");
  await app.press("Check for updates");
  await app.waitUntil(() => calls.length === 2);
  await app.waitFor("Couldn’t check for updates. Try again later.");
});

test("a backup that starts during the download holds up the restart", async () => {
  let downloaded = () => {};
  let backedUp = () => {};
  const { app, calls } = await start({
    platform: "linux", app: { version: "2.0.0", shell: false, canInstall: true },
    downloading: new Promise((done) => { downloaded = done; }), backingUp: new Promise((done) => { backedUp = done; }),
  });
  await app.waitFor("Photoflare 2.0.0 is available");
  await app.press("Back up");
  // These two go on until the test lets them, so their presses are not waited for.
  const installing = app.press("Install and restart");
  await app.waitUntil(() => calls.includes("download app"));
  const backingUp = app.press("Back up now");
  await app.waitUntil(() => calls.includes("back up"));
  downloaded();
  await app.waitFor("Install it once your photos are uploaded.");
  expect(calls.includes("install app")).toBe(false);
  backedUp();
  await Promise.all([installing, backingUp]);
  await app.waitFor("This one replaces the whole app. Your settings stay.");
  await app.press("Install and restart");
  await app.waitUntil(() => calls.includes("install app"));
  expect(calls.filter((call) => call === "download app").length).toBe(1);
});

test("code that is refused is not offered, but a whole app still is", async () => {
  const { app, calls } = await start({ platform: "linux", package: "1.0.1", refused: true });
  await app.waitUntil(() => calls.length === 1);
  await app.press("Account: Ada");
  await app.waitFor("Couldn’t check for updates. Try again later.");
  expect(app.shows("Restart")).toBe(false);

  const other = await start({ platform: "linux", package: "2.0.0", refused: true, app: { version: "2.0.0", shell: false, canInstall: true } });
  await other.app.waitFor("Photoflare 2.0.0 is available");
});

test("an iPhone leaves updates to Apple", async () => {
  const { app, calls } = await start({ platform: "ios", package: "1.0.1", app: { version: "2.0.0", shell: false, canInstall: false } });
  await app.press("Account: Ada");
  await app.waitFor("Open in browser");
  expect(app.shows("Check for updates")).toBe(false);
  expect(calls).toEqual([]);
});

test("code for newer native code is left alone, and the whole app offered", async () => {
  const { app, calls } = await start({ platform: "linux", package: "1.1.0", app: { version: "1.1.0", shell: false, canInstall: true } });
  await app.waitFor("Photoflare 1.1.0 is available");
  expect(app.shows("Install and restart")).toBe(true);
  expect(calls).toEqual(["check"]);
});

test("a version that didn't start is fetched again only when someone asks", async () => {
  const { app, calls } = await start({ platform: "linux", package: "1.0.1", downloaded: "1.0.1" });
  await app.waitUntil(() => calls.length === 1);
  await app.press("Account: Ada");
  await app.waitFor("Version 1.0.1 didn’t start, so you still have the one before.");
  expect(calls).toEqual(["check"]);
  await app.press("Check for updates");
  await app.waitFor("Photoflare 1.0.1 is ready");
});

test("the version after one that didn't start is fetched as usual", async () => {
  const { app } = await start({ platform: "linux", package: "1.0.2", downloaded: "1.0.1" });
  await app.waitFor("Photoflare 1.0.2 is ready");
  expect(app.storage().update).toBe("1.0.2");
});
