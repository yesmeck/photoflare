import { applyD1Migrations, reset as eraseEverything } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { nameDate } from "../src/name-date";
import type { Cluster, DateChanges, DateCounts, Memory, Month, Page, Photo, PhotoGroup, SharedPhoto } from "../src/shared";
import { type Client, reset, signedIn } from "./helpers";

const NOW = Date.parse("2026-12-26T12:00:00Z");

describe("the date in a file's name", () => {
  it.each([
    ["IMG_20190501_123456.jpg", "2019-05-01T12:34:56"],
    ["IMG20190501123456.jpg", "2019-05-01T12:34:56"],
    ["PXL_20210501_123456789.MP.jpg", "2021-05-01T12:34:56"],
    ["VID-20190501-WA0001.mp4", "2019-05-01T12:00:00"],
    ["WP_20140501_001.jpg", "2014-05-01T12:00:00"],
    ["20190501.png", "2019-05-01T12:00:00"],
    ["20190501 (2).png", "2019-05-01T12:00:00"],
    ["2019-05-01 12.34.56.jpg", "2019-05-01T12:34:56"],
    ["Screenshot_2019-05-01-12-34-56.png", "2019-05-01T12:34:56"],
    ["Screenshot 2019-05-01 at 1.34.56\u202fPM.png", "2019-05-01T13:34:56"],
    ["Screenshot 2019-05-01 at 12.34.56 AM.png", "2019-05-01T00:34:56"],
    ["截屏2021-05-01 12.34.56.png", "2021-05-01T12:34:56"],
    ["WhatsApp Image 2019-05-01 at 12.34.56.jpeg", "2019-05-01T12:34:56"],
    ["photo_2019-05-01_12-34-56.jpg", "2019-05-01T12:34:56"],
    ["signal-2019-05-01-123456.jpg", "2019-05-01T12:34:56"],
    ["1985-07-04 wedding.jpg", "1985-07-04T12:00:00"],
    ["2024-02-29.jpg", "2024-02-29T12:00:00"],
    ["2026-12-27 06.00.00.jpg", "2026-12-27T06:00:00"],
  ])("reads %s", (name, date) => expect(nameDate(name, NOW)).toBe(date));

  it.each([
    "6.gif", "IMG_1234.jpg", "IMG_0001.HEIC", "2019.jpg", "2019-05.jpg", "05-01-2019.jpg", "holiday.jpg", "",
    "IMG_20190231_123456.jpg", "2023-02-29.jpg", "2019-13-01.jpg", "IMG_20190501_250000.jpg", "Screenshot 2019-05-01 at 13.34.56 PM.png",
    "IMG_20270501_123456.jpg", "2026-12-29.jpg", "0000-00-00.jpg",
    "scan 20190501 copy.jpg", "4820190501.jpg", "DSC20190501.jpg", "10153045_123456789_n.jpg",
    "2019-05-01-2019-05-08.jpg", "2019-05-01 to 2019-05-08.jpg", "2019-05.01.jpg", "3f2504e0-4f89-11d3-9a0c-0305e82c3301.jpg", "v2019-05-01x.jpg",
  ])("finds none in %j", (name) => expect(nameDate(name, NOW)).toBeNull());
});

let me: Client;
const guess = { dateKnown: false };
const none = { ...guess, onlyStored: true };
/** As a photo from before 0010 is stored. */
const older = async (filename: string, takenAt: string, client = me) => {
  const { id } = await client.upload(filename, { filename, takenAt });
  await env.DB.prepare("UPDATE photos SET date_known = 0 WHERE id = ?").bind(id).run();
  return id;
};
const row = (id: string) => env.DB.prepare("SELECT taken_at, date_known, date_from, file_time, redated_at FROM photos WHERE id = ?").bind(id).first();
const preview = (client = me) => client.json<DateChanges>("/api/dates");
const count = (client = me) => client.json<DateCounts>("/api/dates/count");
const change = async (changes: object[], client = me) => (await client.send("/api/dates", { changes })).json();
const undo = async (client = me) => (await client.send("/api/dates/undo")).json();

describe("photos without a date", () => {
  beforeEach(async () => {
    await reset();
    me = await signedIn("owner");
  });

  it("follow the file, then its name, then the file's own time, and else have none", async () => {
    const at = { takenAt: "2026-10-19T02:02:03" };
    const seen = async (extra: object) => {
      const { takenAt, dateFrom } = await me.upload(crypto.randomUUID(), { ...at, ...extra });
      return [takenAt, dateFrom];
    };
    expect(await seen({ dateKnown: true, filename: "IMG_20190501_123456.jpg" })).toEqual([at.takenAt, undefined]);
    expect(await seen({ ...guess, filename: "IMG_20190501_123456.jpg" })).toEqual(["2019-05-01T12:34:56", "name"]);
    expect(await seen({ ...none, filename: "IMG_20190501_123456.jpg" })).toEqual(["2019-05-01T12:34:56", "name"]);
    expect(await seen({ ...guess, filename: "6.gif" })).toEqual([at.takenAt, "file"]);
    expect(await seen({ ...none, filename: "6.gif" })).toEqual([at.takenAt, "none"]);
    // An app too old to say anything is taken at its word.
    expect(await seen({ filename: "IMG_20190501_123456.jpg" })).toEqual([at.takenAt, undefined]);
    expect(await count()).toEqual({ unsure: 0, redated: 0 });
  });

  it("come after the oldest, on whichever page the boundary falls", async () => {
    for (const n of [1, 2, 3]) await me.upload(`d${n}`, { takenAt: `190${n}-01-01T00:00:00` });
    for (const n of [1, 2, 3]) await me.upload(`n${n}`, { ...none, takenAt: "2026-10-19T02:02:03" });
    const all = await me.names();
    expect([all.slice(0, 3), all.slice(3).sort()]).toEqual([["d3", "d2", "d1"], ["n1", "n2", "n3"]]);
    for (const limit of [1, 2, 3, 4, 5, 6]) {
      const got: string[] = [];
      let cursor: string | null = "";
      while (cursor !== null) {
        const page: Page<Photo> = await me.list(`limit=${limit}&cursor=${cursor}`);
        got.push(...page.photos.map((p) => p.filename.replace(".jpg", "")));
        cursor = page.nextCursor;
      }
      expect(got, `pages of ${limit}`).toEqual(all);
    }
    // Jumping there, and to a month, which goes on into them.
    expect((await me.names("before=0")).sort()).toEqual(["n1", "n2", "n3"]);
    expect(await me.names("before=1902-02")).toEqual(["d2", "d1", ...all.slice(3)]);
  });

  it("have an entry of their own among the months, for apps that know of it", async () => {
    await me.upload("a", { takenAt: "2024-05-01T10:00:00" });
    await me.upload("b", none);
    expect(await me.json<Month[]>("/api/months")).toEqual([{ month: "2024-05", count: 1 }]);
    expect(await me.json<Month[]>("/api/months?undated=1")).toEqual([{ month: "2024-05", count: 1 }, { month: "", count: 1 }]);
  });

  it("come last in searches, albums and share links too, and never as the cover before a dated one", async () => {
    const b = await me.upload("trip b", { ...none, takenAt: "2026-10-19T02:02:03" });
    const a = await me.upload("trip a", { takenAt: "2020-01-01T00:00:00" });
    expect(await me.names("q=trip")).toEqual(["trip a", "trip b"]);
    expect(await me.names("q=2026-10")).toEqual([]);
    const album = (await (await me.send("/api/albums", { title: "Trip" })).json()) as { id: string };
    await me.send("/api/photos/bulk", { ids: [a.id, b.id], action: "album-add", albumId: album.id });
    expect(await me.names(`album=${album.id}`)).toEqual(["trip a", "trip b"]);
    const { shareToken, coverId } = (await (await me.send(`/api/albums/${album.id}`, { shared: true }, "PATCH")).json()) as { shareToken: string; coverId: string };
    expect(coverId).toBe(a.id);
    const shared = await me.json<{ photos: SharedPhoto[] }>(`/api/share/${shareToken}`);
    expect(shared.photos.map((p) => [p.id, p.dateFrom])).toEqual([[a.id, undefined], [b.id, "none"]]);
    // Which guess it is stays private.
    await me.send("/api/photos/bulk", { ids: [(await me.upload("trip c", guess)).id], action: "album-add", albumId: album.id });
    expect((await me.json<{ photos: SharedPhoto[] }>(`/api/share/${shareToken}`)).photos.map((p) => p.dateFrom)).toEqual([undefined, undefined, "none"]);
  });

  it("stay on the map, behind a dated photo, and in groups of similar ones", async () => {
    const b = await me.upload("b", none);
    const clusters = () => me.json<Cluster[]>("/api/places/clusters?area=10,50,30,65&zoom=4");
    expect((await clusters()).map((c) => [c.count, c.coverId])).toEqual([[1, b.id]]);
    const a = await me.upload("a", { takenAt: "2020-01-01T00:00:00" });
    expect((await clusters()).map((c) => [c.count, c.coverId])).toEqual([[2, a.id]]);
    const c = await me.upload("c", none);
    const looks = (ids: string[], bits: string) => me.send("/api/similar/fingerprints", { fingerprints: ids.map((id) => ({ id, bits })) });
    await looks([b.id, c.id], "0123456789abcdef");
    const [d, e] = [await me.upload("d"), await me.upload("e")];
    await looks([d.id, e.id], "fedcba9876543210");
    const groups = await me.json<Page<PhotoGroup>>("/api/similar");
    expect(groups.photos.map((g) => g.photos.map((p) => p.filename).sort())).toEqual([["d.jpg", "e.jpg"], ["b.jpg", "c.jpg"]]);
  });

  it("are no memory, and neither is a date from a name, until someone says so", async () => {
    const memories = () => me.json<Memory[]>("/api/memories?date=2026-05-01");
    const { id } = await me.upload("x", { ...guess, filename: "IMG_20190501_123456.jpg" });
    await me.upload("y", { ...none, takenAt: "2020-05-01T00:00:00" });
    expect(await memories()).toEqual([]);
    await me.send(`/api/photos/${id}`, { takenAt: "2019-05-01T12:34:56" }, "PATCH");
    expect(await memories()).toEqual([{ year: "2019", count: 1, coverId: id }]);
  });

  it("move to their place once someone sets a date, and nothing else does that", async () => {
    await me.upload("new", { takenAt: "2024-01-01T00:00:00" });
    await me.upload("old", { takenAt: "2010-01-01T00:00:00" });
    const { id } = await me.upload("b", none);
    await me.send(`/api/photos/${id}`, { description: "x", favorite: true }, "PATCH");
    expect(await me.names()).toEqual(["new", "old", "b"]);
    const res = await me.send(`/api/photos/${id}`, { takenAt: "2015-01-01T00:00:00" }, "PATCH");
    expect(await res.json()).not.toHaveProperty("dateFrom");
    expect(await me.names()).toEqual(["new", "b", "old"]);
    expect(await row(id)).toEqual({ taken_at: "2015-01-01T00:00:00", date_known: 1, date_from: null, file_time: null, redated_at: null });
  });
});

describe("correcting earlier dates", () => {
  const BUCKET = "2026-10-19T02:02:03";
  beforeEach(async () => {
    await reset();
    me = await signedIn("owner");
  });

  it("shows what would change, changes just that, and undoes it", async () => {
    const gif = await older("6.gif", BUCKET);
    const named = await older("IMG_20190501_123456.jpg", BUCKET);
    const left = await older("7.gif", BUCKET);
    await me.upload("camera", { takenAt: "2020-01-01T00:00:00", dateKnown: true });
    await me.upload("from an older app", { takenAt: "2018-01-01T00:00:00" });
    await me.upload("new file", { ...guess, takenAt: "2017-01-01T00:00:00" });
    const before = await env.DB.prepare("SELECT * FROM photos ORDER BY id").all();

    const { changes, next } = await preview();
    expect(next).toBeNull();
    expect(changes).toHaveLength(3);
    expect(changes.find((c) => c.id === named)).toEqual({ id: named, filename: "IMG_20190501_123456.jpg", from: BUCKET, to: "2019-05-01T12:34:56" });
    expect(changes.find((c) => c.id === gif)).toEqual({ id: gif, filename: "6.gif", from: BUCKET, to: null });
    expect((await env.DB.prepare("SELECT * FROM photos ORDER BY id").all()).results).toEqual(before.results);

    expect(await change(changes.filter((c) => c.id !== left))).toEqual({ changed: 2 });
    expect(await me.names()).toEqual(["7.gif", "camera", "IMG_20190501_123456", "from an older app", "new file", "6.gif"]);
    expect(await count()).toEqual({ unsure: 1, redated: 2 });
    // Asked twice, as when the answer got lost.
    expect(await change(changes.filter((c) => c.id !== left))).toEqual({ changed: 0 });

    expect(await undo()).toEqual({ left: 0 });
    expect((await env.DB.prepare("SELECT * FROM photos ORDER BY id").all()).results).toEqual(before.results);
  });

  it("passes over what is no longer as it was shown", async () => {
    const [byHand, trashed, moved, fine] = [await older("1.gif", BUCKET), await older("2.gif", BUCKET), await older("3.gif", BUCKET), await older("4.gif", BUCKET)];
    const { changes } = await preview();
    await me.send(`/api/photos/${byHand}`, { takenAt: BUCKET }, "PATCH");
    await me.send("/api/photos/bulk", { ids: [trashed], action: "trash" });
    await env.DB.prepare("UPDATE photos SET taken_at = '2001-01-01T00:00:00' WHERE id = ?").bind(moved).run();
    expect(await change(changes)).toEqual({ changed: 1 });
    expect((await row(fine))!.taken_at).toBe("");
    expect(await row(byHand)).toMatchObject({ taken_at: BUCKET, date_known: 1 });
  });

  it("never touches camera dates or makes up others, whatever is asked", async () => {
    const camera = await me.upload("IMG_20190501_123456", { takenAt: BUCKET, dateKnown: true });
    const unsaid = await me.upload("IMG_20190502_123456", { takenAt: BUCKET });
    const gif = await older("6.gif", BUCKET);
    const ask = (id: string, to: string | null) => ({ id, from: BUCKET, to });
    expect(await change([ask(camera.id, "2019-05-01T12:34:56"), ask(unsaid.id, "2019-05-02T12:34:56"), ask(gif, "2000-01-01T00:00:00"), ask("nothing", null)])).toEqual({ changed: 0 });
    for (const changes of [[], [{}], [{ id: gif, from: "x", to: null }], [{ id: gif, from: BUCKET }], "all", Array(201).fill(ask(gif, null))]) {
      expect((await me.send("/api/dates", { changes })).status).toBe(400);
    }
  });

  it("keeps a date set by hand afterwards when the rest is undone", async () => {
    const [a, b] = [await older("1.gif", BUCKET), await older("2.gif", BUCKET)];
    await change((await preview()).changes);
    await me.send(`/api/photos/${a}`, { takenAt: "2015-01-01T00:00:00" }, "PATCH");
    expect(await count()).toEqual({ unsure: 0, redated: 1 });
    await undo();
    expect([(await row(a))!.taken_at, (await row(b))!.taken_at]).toEqual(["2015-01-01T00:00:00", BUCKET]);
  });

  it("is for one's own photos, and for those who are signed in", async () => {
    const mine = await older("6.gif", BUCKET);
    const other = await signedIn("other");
    await older("7.gif", BUCKET, other);
    expect((await preview(other)).changes.map((c) => c.filename)).toEqual(["7.gif"]);
    expect(await change((await preview()).changes, other)).toEqual({ changed: 0 });
    await change((await preview()).changes);
    await undo(other);
    expect(await count(other)).toEqual({ unsure: 1, redated: 0 });
    expect((await row(mine))!.taken_at).toBe("");
    other.cookies.clear();
    for (const path of ["/api/dates", "/api/dates/count"]) expect((await other.call(path)).status).toBe(401);
    for (const path of ["/api/dates", "/api/dates/undo"]) expect((await other.send(path)).status).toBe(401);
  });

  it("goes through more than a page, and undoes in steps", async () => {
    await env.DB.prepare(
      `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 1100)
       INSERT INTO photos (id, user_id, hash, status, kind, filename, mime, size, width, height, taken_at, created_at, date_known)
       SELECT printf('p%04d', i), 'owner', i, 'ready', 'image', i || '.gif', 'image/gif', 1, 1, 1, '${BUCKET}', 1, 0 FROM n`,
    ).run();
    const first = await preview();
    const second = await me.json<DateChanges>(`/api/dates?after=${first.next}`);
    const third = await me.json<DateChanges>(`/api/dates?after=${second.next}`);
    const all = [first, second, third].flatMap((p) => p.changes);
    expect([all.length, new Set(all.map((c) => c.id)).size, third.next]).toEqual([1100, 1100, null]);
    for (let i = 0; i < all.length; i += 200) await change(all.slice(i, i + 200));
    expect(await count()).toEqual({ unsure: 0, redated: 1100 });
    expect([await undo(), await undo(), await undo()]).toEqual([{ left: 600 }, { left: 100 }, { left: 0 }]);
  });

  it("reads the library from the index it had, without sorting", async () => {
    const plan = async (sql: string) => JSON.stringify((await env.DB.prepare(`EXPLAIN QUERY PLAN ${sql}`).all()).results);
    const library = await plan("SELECT * FROM photos p WHERE p.user_id = 'a' AND p.status = 'ready' AND p.deleted_at IS NULL AND (p.taken_at, p.id) < ('', 'x') ORDER BY p.taken_at DESC, p.id DESC LIMIT 9");
    expect(library).toContain("photos_timeline");
    expect(library).not.toContain("TEMP B-TREE");
  });
});

it("changes no row of an existing library by itself", async () => {
  await eraseEverything();
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS.filter((m) => m.name < "0010"));
  await env.DB.prepare(
    `INSERT INTO photos (id, user_id, hash, status, kind, filename, mime, size, width, height, taken_at, created_at, date_known)
     VALUES ('p', 'owner', 'h', 'ready', 'image', '6.gif', 'image/gif', 1, 1, 1, '2026-10-19T02:02:03', 1, 0)`,
  ).run();
  const before = await env.DB.prepare("SELECT * FROM photos").first();
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  expect(await env.DB.prepare("SELECT * FROM photos").first()).toEqual({ ...before, date_from: null, file_time: null, redated_at: null });
  const client = await signedIn("owner");
  expect((await client.list()).photos[0]).toMatchObject({ takenAt: "2026-10-19T02:02:03", dateFrom: "unsure" });
});
