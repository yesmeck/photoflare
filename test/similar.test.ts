import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { fingerprint, SIMILAR_BITS } from "../src/fingerprint";
import type { Page, PhotoGroup, Unchecked } from "../src/shared";
import { Client, reset, signedIn } from "./helpers";

let me: Client;
beforeEach(async () => {
  await reset();
  me = await signedIn("owner");
});

/** The fingerprint with these bits flipped. */
const flip = (bits: string, ...at: number[]) =>
  at.reduce((n, bit) => n ^ (1n << BigInt(bit)), BigInt(`0x${bits}`)).toString(16).padStart(16, "0");
const A = "93a5c17e60d2b48f";
const FAR = "6c5a3e819f2d4b70"; // every bit of A flipped

const check = (client: Client, ...fingerprints: { id: string; bits: string | null }[]) =>
  client.send("/api/similar/fingerprints", { fingerprints });
async function add(name: string, bits: string | null, extra: Record<string, unknown> = {}, client = me) {
  const { id } = await client.upload(name, extra);
  expect((await check(client, { id, bits })).status).toBe(200);
  return id;
}
const groups = async (client = me) => (await client.json<Page<PhotoGroup>>("/api/similar")).photos;
const names = async (client = me) =>
  (await groups(client)).map((g) => g.photos.map((p) => p.filename.replace(".jpg", "")).sort().join(" ")).sort();
const count = async () => (await me.json<{ count: number }>("/api/similar/count")).count;
const bulk = (action: string, ...ids: string[]) => me.send("/api/photos/bulk", { ids, action });

describe("grouping", () => {
  it("groups photos up to 7 bits apart, wherever the bits are", async () => {
    await add("a", A);
    await add("same", A);
    await add("spread", flip(A, 0, 1, 17, 18, 33, 34, 50)); // no quarter is unchanged
    await add("outside", flip(A, 0, 1, 17, 18, 33, 34, 50, 51));
    await add("far", FAR);
    // "outside" is one bit from "spread", so it belongs too.
    expect(await names()).toEqual(["a outside same spread"]);
  });

  it("leaves photos 8 bits apart alone", async () => {
    await add("a", A);
    await add("b", flip(A, 0, 1, 17, 18, 33, 34, 50, 51));
    expect(await groups()).toEqual([]);
    expect(await count()).toBe(0);
  });

  it("finds every distance the search promises", async () => {
    // Deterministic, spread over all 64 bits.
    let seed = 7;
    const random = () => (seed = (seed * 48271) % 2147483647);
    const list: { id: string; bits: string }[] = [];
    for (let i = 0; i < 20; i++) {
      const bits = Array.from({ length: 4 }, () => (random() & 0xffff).toString(16).padStart(4, "0")).join("");
      const at = new Set<number>();
      while (at.size < 7) at.add(random() % 64);
      list.push({ id: (await me.upload(`x${i}`)).id, bits }, { id: (await me.upload(`y${i}`)).id, bits: flip(bits, ...at) });
    }
    for (let i = 0; i < list.length; i += 10) await check(me, ...list.slice(i, i + 10));
    expect(await count()).toBe(20);
  });

  it("joins two groups when a photo between them arrives, in one request or several", async () => {
    const left = flip(A, 0, 1, 2, 3, 4);
    const right = flip(A, 60, 61, 62, 63, 40);
    await add("l1", left);
    await add("l2", left);
    await add("r1", right);
    await add("r2", right);
    expect(await names()).toEqual(["l1 l2", "r1 r2"]);
    await add("middle", A);
    expect(await names()).toEqual(["l1 l2 middle r1 r2"]);
    expect(await count()).toBe(1);

    const ids = await Promise.all(["p", "q", "r"].map(async (n) => (await me.upload(n)).id));
    await check(me, ...ids.map((id) => ({ id, bits: FAR })));
    expect(await names()).toEqual(["l1 l2 middle r1 r2", "p q r"]);
  });

  it("finds photos that arrive at the same time", async () => {
    const ids = await Promise.all(["a", "b", "c", "d"].map(async (n) => (await me.upload(n)).id));
    await Promise.all(ids.map((id) => check(me, { id, bits: A })));
    expect(await names()).toEqual(["a b c d"]);
  });

  it("puts the largest first and leaves plain pictures and videos out", async () => {
    await add("small", A, { width: 640, height: 480 });
    await add("large", A, { width: 4000, height: 3000 });
    await add("blank1", null);
    await add("blank2", null);
    await add("film1", A, { mime: "video/mp4" });
    const [group, ...rest] = await groups();
    expect(rest).toEqual([]);
    expect(group!.photos.map((p) => p.filename)).toEqual(["large.jpg", "small.jpg"]);
    expect(group!.count).toBe(2);
  });

  it("pages through many groups without gaps or repeats", async () => {
    // Written directly: 45 groups of two would be 90 uploads.
    const rows = Array.from({ length: 90 }, (_, i) => ({ id: `p${i}`, group: `g${i >> 1}` }));
    const json = JSON.stringify(rows);
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO photos (id, user_id, hash, status, kind, filename, mime, size, width, height, taken_at, created_at)
         SELECT value ->> 'id', 'owner', value ->> 'id', 'ready', 'image', 'x.jpg', 'image/jpeg', 1, 1, 1, '2024-01-01T00:00:00', 1 FROM json_each(?)`,
      ).bind(json),
      env.DB.prepare(
        `INSERT INTO fingerprints (photo_id, user_id, compared, group_id) SELECT value ->> 'id', 'owner', 1, value ->> 'group' FROM json_each(?)`,
      ).bind(json),
    ]);
    const seen: string[] = [];
    let cursor: string | null = "";
    while (cursor !== null) {
      const page: Page<PhotoGroup> = await me.json(`/api/similar${cursor && `?cursor=${encodeURIComponent(cursor)}`}`);
      seen.push(...page.photos.map((g) => g.id));
      cursor = page.nextCursor;
    }
    expect(seen).toHaveLength(45);
    expect(new Set(seen).size).toBe(45);
    expect(await count()).toBe(45);
  });
});

describe("reviewing", () => {
  it("removes nothing by itself", async () => {
    await add("a", A);
    await add("b", A);
    await groups();
    expect((await me.names()).sort()).toEqual(["a", "b"]);
    expect(await me.names("trash=1")).toEqual([]);
  });

  it("follows the trash: a lone survivor is no group, a restored photo is one again", async () => {
    await add("a", A);
    const b = await add("b", A);
    await bulk("trash", b);
    expect(await groups()).toEqual([]);
    await bulk("restore", b);
    expect(await names()).toEqual(["a b"]);
    await bulk("trash", b);
    await bulk("delete", b);
    expect(await count()).toBe(0);
    const { results } = await env.DB.prepare("SELECT * FROM fingerprints").all();
    expect(results).toHaveLength(1);
  });

  it("hides a group that is kept until a new photo joins it", async () => {
    await add("a", A);
    await add("b", A);
    const [group] = await groups();
    const keep = (kept: boolean) => me.send(`/api/similar/${group!.id}`, { kept }, "PATCH");
    await keep(true);
    expect(await groups()).toEqual([]);
    await keep(false);
    expect(await count()).toBe(1);
    await keep(true);
    await add("c", A);
    expect(await names()).toEqual(["a b c"]);
  });
});

describe("older photos", () => {
  it("lists what has no fingerprint yet, once", async () => {
    const a = await me.upload("a");
    const b = await me.upload("b");
    await me.upload("film", { mime: "video/mp4" });
    const trashed = await me.upload("trashed");
    await bulk("trash", trashed.id);
    const unchecked = () => me.json<Unchecked>("/api/similar/unchecked");
    const before = await unchecked();
    expect(before.ids.sort()).toEqual([a.id, b.id].sort());
    expect(before).toMatchObject({ total: 2, nextCursor: null });
    await check(me, { id: a.id, bits: A }, { id: b.id, bits: null });
    expect(await unchecked()).toEqual({ ids: [], total: 0, nextCursor: null });
  });

  it("finishes a comparison that was cut off, and repeating one changes nothing", async () => {
    await add("a", A);
    const b = (await me.upload("b")).id;
    await env.DB.prepare("INSERT INTO fingerprints (photo_id, user_id, q0, q1, q2, q3) VALUES (?, 'owner', ?, ?, ?, ?)")
      .bind(b, 0x93a5, 0xc17e, 0x60d2, 0xb48f).run();
    expect((await me.json<Unchecked>("/api/similar/unchecked")).ids).toEqual([b]);
    for (let i = 0; i < 2; i++) await check(me, { id: b, bits: A });
    expect(await names()).toEqual(["a b"]);
  });
});

describe("limits", () => {
  it("keeps libraries apart", async () => {
    const other = await signedIn("other");
    const mine = await add("a", A);
    await add("b", A, {}, other);
    await add("c", A, {}, other);
    expect(await groups()).toEqual([]);
    expect(await names(other)).toEqual(["b c"]);
    // Neither someone else's photo nor their group can be touched.
    const unchecked = (await me.upload("d")).id;
    await check(other, { id: unchecked, bits: A }, { id: mine, bits: A });
    expect((await me.json<Unchecked>("/api/similar/unchecked")).ids).toEqual([unchecked]);
    const [group] = await groups(other);
    await me.send(`/api/similar/${group!.id}`, { kept: true }, "PATCH");
    expect(await names(other)).toEqual(["b c"]);
    expect((await new Client().call("/api/similar")).status).toBe(401);
  });

  it("never groups what others add to an album", async () => {
    const friend = await signedIn("friend");
    const album = (await (await me.send("/api/albums", { title: "Trip" })).json()) as { id: string };
    await env.DB.prepare("INSERT INTO album_members VALUES (?, 'friend', 1)").bind(album.id).run();
    const mine = await add("mine", A);
    const theirs = await add("theirs", A, {}, friend);
    await me.send("/api/photos/bulk", { ids: [mine], action: "album-add", albumId: album.id });
    await friend.send("/api/photos/bulk", { ids: [theirs], action: "album-add", albumId: album.id });
    expect((await me.list(`album=${album.id}`)).photos).toHaveLength(2);
    for (const person of [me, friend]) {
      expect(await groups(person)).toEqual([]);
      expect((await person.json<Unchecked>("/api/similar/unchecked")).total).toBe(0);
    }
  });

  it("refuses malformed fingerprints", async () => {
    const { id } = await me.upload("a");
    for (const bits of ["", "xyz", A.toUpperCase(), `${A}0`, 5, undefined]) {
      expect((await me.send("/api/similar/fingerprints", { fingerprints: [{ id, bits }] })).status).toBe(400);
    }
    expect((await check(me)).status).toBe(400);
    expect((await check(me, ...Array.from({ length: 11 }, () => ({ id, bits: A })))).status).toBe(400);
  });

  it("looks at a small part of a large library", async () => {
    const LIBRARY = 20_000;
    const digits = `WITH RECURSIVE n (i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < ${LIBRARY - 1})`;
    await env.DB.batch([
      env.DB.prepare(
        `${digits} INSERT INTO photos (id, user_id, hash, status, kind, filename, mime, size, width, height, taken_at, created_at)
         SELECT 'n' || i, 'owner', 'n' || i, 'ready', 'image', 'x.jpg', 'image/jpeg', 1, 1, 1, '2024-01-01T00:00:00', 1 FROM n`,
      ),
      env.DB.prepare(
        `${digits} INSERT INTO fingerprints (photo_id, user_id, q0, q1, q2, q3, compared)
         SELECT 'n' || i, 'owner', (i * 40503) & 65535, (i * 30011 + 7) & 65535, (i * 52711 + 99) & 65535, (i * 11117 + 5) & 65535, 1 FROM n`,
      ),
    ]);
    const { id } = await me.upload("new");
    let read = 0;
    const db = env.DB;
    const counting = {
      prepare: (sql: string) => db.prepare(sql),
      batch: async (list: D1PreparedStatement[]) => {
        const results = await db.batch(list);
        read += results.reduce((sum, r) => sum + r.meta.rows_read, 0);
        return results;
      },
    };
    const { saveFingerprints } = await import("../src/worker/similar");
    await saveFingerprints({ ...env, DB: counting as unknown as D1Database }, "owner", [{ id, bits: A }]);
    expect(read).toBeGreaterThan(0);
    expect(read).toBeLessThan(LIBRARY / 20);
  });
});

describe("fingerprint", () => {
  /** A made-up scene: a gradient with a bright disc and a dark block. */
  function scene(width: number, height: number, change = (v: number) => v) {
    const pixels = new Uint8ClampedArray(width * height * 4);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const [u, v] = [x / width, y / height];
        const disc = (u - 0.7) ** 2 + (v - 0.3) ** 2 < 0.03;
        const block = u > 0.1 && u < 0.4 && v > 0.55 && v < 0.9;
        const light = change(disc ? 240 : block ? 20 : 60 + 90 * u + 50 * v);
        pixels.set([light, light, light, 255], (y * width + x) * 4);
      }
    }
    return fingerprint(pixels, width, height);
  }
  const distance = (a: string | null, b: string | null) =>
    [...(BigInt(`0x${a}`) ^ BigInt(`0x${b}`)).toString(2)].filter((d) => d === "1").length;

  it("survives resizing and changes of light", () => {
    const original = scene(640, 480);
    expect(original).toMatch(/^[0-9a-f]{16}$/);
    expect(distance(original, scene(200, 150))).toBeLessThanOrEqual(4);
    expect(distance(original, scene(640, 480, (v) => v * 1.1 + 8))).toBeLessThanOrEqual(SIMILAR_BITS);
    expect(distance(original, scene(640, 480, (v) => 255 - v))).toBeGreaterThan(20);
    expect(scene(3, 2)).toMatch(/^[0-9a-f]{16}$/);
  });

  it("has nothing to say about blank pictures", () => {
    expect(scene(64, 64, () => 128)).toBeNull();
  });

  it("agrees with the apps", () => {
    // The same picture and answer as in app/ext/photoflare-native/src/fingerprint.rs.
    const [width, height] = [97, 61];
    const pixels = new Uint8ClampedArray(width * height * 4);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        pixels.set([(x * x + y * 3) % 256, (x * 5 + y * y) % 256, (x * y) % 256, 255], (y * width + x) * 4);
      }
    }
    expect(fingerprint(pixels, width, height)).toBe("84042d2dae2d6f5f");
  });
});
