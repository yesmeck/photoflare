import { expect, open, test } from "nsh/test";

const SERVER = "https://library.test";

// Choosing a bucket, then folders, then starting: each step has to say what it does, and that checking brings in nothing.

const bound = { id: "r2", name: "Connected bucket", kind: "bound", jurisdiction: null };
const bucket = (name: string, jurisdiction: string | null = null) => ({ id: `bucket:${jurisdiction ?? "default"}:${name}`, name, kind: "bucket", jurisdiction });
const file = (path: string) => ({ id: path, version: "1", path, size: 585836, modified: 0, ownTime: false, type: null });
const job = (phase: string, more: object = {}) => ({
  id: "j", source: "r2", folders: [""], albums: false, phase, total: { files: 1, bytes: 585836, unsupported: 0 },
  folder: 0, next: null, round: 0, added: 0, known: 0, note: "", counts: { failed: 0, skipped: 0, date: 0 }, ...more,
});
type Pages = Record<string, { folders?: string[]; files?: object[]; next?: string | null }>;

async function start(options: { state?: object; sources?: object[]; byKey?: boolean; problem?: string; pages?: Pages } = {}) {
  const asked: string[] = [];
  const app = await open("./import.fixture.tsx", {
    platform: "web",
    width: 390,
    height: 900,
    host: {
      handlers: {
        page: { origin: SERVER, hover: false }, busy: null, "import.state": options.state ?? null, "import.issues": [],
        "import.check": null, "import.start": null,
      },
    },
    network: {
      [`${SERVER}/api/import`]: { body: { sources: options.sources ?? [bound], byKey: options.byKey ?? false, problem: options.problem ?? null } },
      [`${SERVER}/api/import/*/files?*`]: (request: { url: string }) => {
        const url = new URL(request.url);
        const name = decodeURIComponent(url.pathname.split("/")[3]!);
        const key = `${name} ${url.searchParams.get("folder")}${url.searchParams.has("next") ? ` ${url.searchParams.get("next")}` : ""}`;
        asked.push(key);
        return { body: { folders: [], files: [], next: null, ...options.pages?.[key] } };
      },
    },
  });
  const calls = () => app.host.calls().filter((call) => call.name === "import.check" || call.name === "import.start").map((call) => [call.name, call.data]);
  const says = (text: string) => app.texts().some((shown) => shown.includes(text));
  return { app, asked, calls, says };
}

test("a bucket without folders says so, and continuing starts nothing", async () => {
  const { app, calls, says } = await start({ pages: { "r2 ": { files: [file("a.png")] } } });
  await app.waitFor("This bucket has no folders, only 1 file. Tick “Everything in this bucket” to import it.");
  expect(says("This bucket was chosen when the app was deployed.")).toBe(true);
  expect(says("Continue only checks how much there is.")).toBe(true);
  await app.press("label:Import Everything in this bucket");
  await app.waitFor("Everything in this bucket is chosen");
  await app.press("id:check");
  expect(calls()).toEqual([["import.check", { source: "r2", folders: [""] }]]);
  await app.host.send("import.change", job("ready"));
  await app.waitFor("Nothing has been copied yet. Press “Start import” to begin.");
  await app.press("id:import-start");
  expect(calls().map(([name]) => name)).toEqual(["import.check", "import.start"]);
});

test("the start button comes before the notes, so a phone shows it without scrolling", async () => {
  const { app } = await start({ state: job("ready") });
  await app.waitFor("id:import-start");
  const texts = app.texts();
  expect(texts.indexOf("Start import")).toBeLessThan(texts.findIndex((text) => text.startsWith("This stores a second copy")));
});

test("a finished import says where the photos are", async () => {
  const { app } = await start({ state: job("done", { added: 1 }) });
  await app.waitFor("New ones are in your library, sorted by the date each was taken, so older ones are further down and ones without a date come last.");
});

test("with a key, a bucket is chosen first, then folders at any depth", async () => {
  const { app, asked, calls, says } = await start({
    byKey: true,
    sources: [bucket("holidays"), bucket("scans", "eu")],
    pages: {
      "bucket:eu:scans ": { folders: ["2023 été/", "照片/"], files: [file("a.jpg")] },
      "bucket:eu:scans 2023 été/": { folders: ["2023 été/Big trip/"] },
    },
  });
  await app.waitFor("holidays");
  expect(asked).toEqual([]);
  expect(says("2. Choose folders")).toBe(false);
  expect(says("Kept in the EU")).toBe(true);
  expect(says("chosen when the app was deployed")).toBe(false);
  await app.press("label:Import from scans");
  await app.waitFor("照片");
  expect(says("Nothing chosen yet")).toBe(true);
  await app.press("label:Import 照片");
  await app.press("label:Open 2023 été");
  await app.press("label:Import Big trip");
  await app.waitFor("2 folders chosen: 2023 été/Big trip, 照片");
  await app.press("Up");
  await app.press("id:check");
  expect(calls()).toEqual([["import.check", { source: "bucket:eu:scans", folders: ["照片/", "2023 été/Big trip/"] }]]);
  // Another bucket starts from nothing.
  await app.press("Choose another");
  await app.press("label:Import from holidays");
  await app.waitFor("This bucket is empty, so there is nothing to import.");
  expect(says("folders chosen")).toBe(false);
});

test("folders are found although the first pages only have files", async () => {
  const { app, says } = await start({
    pages: {
      "r2 ": { files: [file("a.jpg")], next: "p2" },
      "r2  p2": { files: [file("b.jpg")], next: "p3" },
      "r2  p3": { folders: ["y/"], next: "p4" },
      "r2  p4": { folders: ["z/"] },
    },
  });
  await app.waitFor("y");
  expect(says("has no folders")).toBe(false);
  await app.press("Look for more folders");
  await app.waitFor("z");
  expect(says("Not in a folder of their own: 2 files")).toBe(true);
});

test("a key that doesn't work is explained, and the connected bucket still offered", async () => {
  const { app } = await start({ byKey: true, problem: "Cloudflare doesn’t accept the import key.", pages: { "r2 ": { folders: ["a/"] } } });
  await app.waitFor("Cloudflare doesn’t accept the import key.");
  await app.waitFor("label:Import a");
});
