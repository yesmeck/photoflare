import { expect, open, test } from "nsh/test";

const SERVER = "https://library.test";

function start(options: { platform: "linux" | "android"; package?: string; app?: { version: string; shell: boolean; canInstall: boolean }; fails?: boolean }) {
  const calls: string[] = [];
  const app = open("./App.tsx", {
    platform: options.platform,
    width: 1000,
    height: 900,
    storage: { connection: JSON.stringify({ server: SERVER, token: "t", mediaKey: "k" }) },
    network: {
      [`${SERVER}/api/session`]: { body: { user: { id: "u", name: "Ada", isAdmin: true } } },
      [`${SERVER}/api/summary`]: { body: { photos: 0, videos: 0, favorites: 0, trash: 0, bytes: 0, tags: [] } },
      [`${SERVER}/api/months*`]: { body: [] },
      [`${SERVER}/api/albums`]: { body: [] },
      [`${SERVER}/api/photos?*`]: { body: { photos: [], next: null } },
    },
    modules: {
      "photoflare-native": { "Device.access": async () => "full", "Device.defaultFolders": () => [], "Device.list": async () => [], "Device.name": () => "Test" },
      "nsh/updater": {
        runningPackage: null,
        shellInfo: { version: "1.0.0", build: 1, nshVersion: "0.9.0", packages: true },
        checkForPackage: async () => {
          calls.push("check");
          if (options.fails) throw new Error("offline");
          return options.package ? { version: options.package, build: 2 } : null;
        },
        downloadPackage: async () => void calls.push("download package"),
        restartToPackage: async () => void calls.push("restart"),
        checkForUpdate: async () => (options.app ? { ...options.app, url: "https://github.com/download" } : null),
        downloadUpdate: async () => void calls.push("download app"),
        installAndRestart: async () => void calls.push("install app"),
      },
    },
  });
  return app.then((app) => ({ app, calls }));
}

test("a desktop fetches new code by itself and offers a restart", async () => {
  const { app, calls } = await start({ platform: "linux", package: "1.1.0" });
  await app.waitFor("Photoflare 1.1.0 is ready");
  expect(calls).toEqual(["check", "download package"]);
  await app.press("Restart");
  await app.waitUntil(() => calls.includes("restart"));
});

test("a phone fetches new code without interrupting", async () => {
  const { app, calls } = await start({ platform: "android", package: "1.1.0" });
  await app.waitUntil(() => calls.includes("download package"));
  await app.press("Account: Ada");
  await app.waitFor("Version 1.1.0 is downloaded and starts next time you open the app.");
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
