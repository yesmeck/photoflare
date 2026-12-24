import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import type { Album, Page, Photo, SharedPhoto, Summary } from "../src/shared";
import { purge } from "../src/worker/library";
import { parseRange } from "../src/worker/media";
import { bytes, Client, reset, signedIn } from "./helpers";

let me: Client;
const anyone = new Client();

beforeEach(async () => {
  await reset();
  me = await signedIn("owner");
});

describe("uploads", () => {
  it("stores the exact original and keeps unfinished uploads hidden", async () => {
    const { res, data } = await me.reserve("a");
    const { id } = (await res.json()) as { id: string };
    await me.put(id, "original", data);
    expect((await me.call(`/api/uploads/${id}/commit`, { method: "POST" })).status).toBe(409);
    expect(await me.names()).toEqual([]);

    // Sending the same file again resumes the same row.
    expect(await (await me.reserve("a")).res.json()).toEqual({ id, duplicate: false, trashed: false });
    const photo = await me.upload("a");
    expect(photo.id).toBe(id);
    const original = await me.call(`/media/${id}/original`);
    expect(await original.text()).toBe("a");
    expect(original.headers.get("content-type")).toBe("image/jpeg");
  });

  it("detects duplicates, including ones in the trash", async () => {
    const { id } = await me.upload("a");
    expect(await (await me.reserve("a")).res.json()).toEqual({ id, duplicate: true, trashed: false });
    await me.send("/api/photos/bulk", { ids: [id], action: "trash" });
    expect(await (await me.reserve("a")).res.json()).toEqual({ id, duplicate: true, trashed: true });
  });

  it("rejects corrupted bytes, overwrites, and unsupported types", async () => {
    const { res } = await me.reserve("a");
    const { id } = (await res.json()) as { id: string };
    expect((await me.put(id, "original", bytes("b"))).status).toBeGreaterThanOrEqual(400);
    expect(await env.BUCKET.head(`originals/${id}.jpg`)).toBeNull();
    const done = await me.upload("a");
    expect((await me.put(done.id, "original", bytes("a"))).status).toBe(409);
    expect((await me.reserve("s", { mime: "image/svg+xml" })).res.status).toBe(400);
    expect((await me.reserve("d", { takenAt: "2024-02-31T00:00:00" })).res.status).toBe(400);
  });

  it("assembles multipart uploads", async () => {
    const data = new Uint8Array(6 * 1024 * 1024).fill(7);
    const { res } = await me.reserve("big", { hash: `p:${"a".repeat(64)}`, size: data.length, mime: "video/mp4", filename: "big.mp4" });
    const { id } = (await res.json()) as { id: string };
    const { uploadId } = (await (await me.call(`/api/uploads/${id}/multipart`, { method: "POST" })).json()) as { uploadId: string };
    const parts = [];
    for (const [i, chunk] of [data.slice(0, 5 * 1024 * 1024), data.slice(5 * 1024 * 1024)].entries()) {
      const part = await me.call(`/api/uploads/${id}/multipart/${i + 1}?uploadId=${encodeURIComponent(uploadId)}`, {
        method: "PUT", body: chunk, headers: { "content-length": String(chunk.length) },
      });
      parts.push(await part.json());
    }
    expect((await me.send(`/api/uploads/${id}/multipart/complete`, { uploadId, parts })).status).toBe(200);
    await me.put(id, "preview", bytes("p"));
    await me.put(id, "thumb", bytes("t"));
    expect((await me.call(`/api/uploads/${id}/commit`, { method: "POST" })).status).toBe(200);

    const range = await me.call(`/media/${id}/original`, { headers: { range: "bytes=10-19" } });
    expect(range.status).toBe(206);
    expect(range.headers.get("content-range")).toBe(`bytes 10-19/${data.length}`);
    expect((await range.arrayBuffer()).byteLength).toBe(10);
  });
});

describe("browsing", () => {
  it("pages without gaps or repeats when photos share a timestamp", async () => {
    for (let i = 0; i < 7; i++) await me.upload(`p${i}`);
    const seen: string[] = [];
    let cursor: string | null = "";
    while (cursor !== null) {
      const page: Page<Photo> = await me.list(`limit=3${cursor && `&cursor=${encodeURIComponent(cursor)}`}`);
      seen.push(...page.photos.map((p) => p.id));
      cursor = page.nextCursor;
    }
    expect(seen).toHaveLength(7);
    expect(new Set(seen).size).toBe(7);
  });

  it("filters, searches and jumps to a month", async () => {
    const a = await me.upload("harbour", { takenAt: "2023-01-05T10:00:00" });
    await me.upload("forest", { takenAt: "2024-06-05T10:00:00", camera: null });
    await me.call(`/api/photos/${a.id}`, {
      method: "PATCH", body: JSON.stringify({ tags: ["Sea  Side", "winter"], favorite: true, description: "100% calm_water" }),
    });
    expect(await me.names()).toEqual(["forest", "harbour"]);
    expect(await me.names("favorite=1")).toEqual(["harbour"]);
    expect(await me.names("tag=sea%20side")).toEqual(["harbour"]);
    expect(await me.names("q=FUJI%20winter")).toEqual(["harbour"]);
    expect(await me.names("q=100%25")).toEqual(["harbour"]);
    expect(await me.names("q=forest%20winter")).toEqual([]);
    expect(await me.names("before=2024-06")).toEqual(["harbour"]);
    expect(await (await me.call("/api/months")).json()).toEqual([
      { month: "2024-06", count: 1 }, { month: "2023-01", count: 1 },
    ]);
    const summary = (await (await me.call("/api/summary")).json()) as Summary;
    expect(summary).toMatchObject({ photos: 2, favorites: 1, trash: 0, videos: 0 });
    expect(summary.tags.map((t) => t.tag)).toEqual(["sea side", "winter"]);
  });
});

describe("trash", () => {
  it("only destroys photos that are already in the trash", async () => {
    const { id } = await me.upload("a");
    await me.send("/api/photos/bulk", { ids: [id], action: "delete" });
    expect(await me.names()).toEqual(["a"]);
    await me.send("/api/photos/bulk", { ids: [id], action: "trash" });
    expect(await me.names()).toEqual([]);
    expect(await me.names("trash=1")).toEqual(["a"]);
    await me.send("/api/photos/bulk", { ids: [id], action: "restore" });
    expect(await me.names()).toEqual(["a"]);
    await me.send("/api/photos/bulk", { ids: [id], action: "trash" });
    await me.send("/api/photos/bulk", { ids: [id], action: "delete" });
    expect(await me.names("trash=1")).toEqual([]);
    expect((await env.BUCKET.list()).objects.filter((o) => o.key.includes(id))).toEqual([]);
  });

  it("purges only expired trash and abandoned uploads", async () => {
    const day = 86_400_000;
    const kept = await me.upload("kept");
    const old = await me.upload("old");
    await me.send("/api/photos/bulk", { ids: [old.id], action: "trash" });
    await me.reserve("abandoned");
    expect(await purge(env, Date.now() + day)).toBe(0);
    expect(await purge(env, Date.now() + 3 * day)).toBe(1);
    expect(await me.names("trash=1")).toEqual(["old"]);
    expect(await purge(env, Date.now() + 31 * day)).toBe(1);
    expect((await me.list()).photos.map((p) => p.id)).toEqual([kept.id]);
  });
});

describe("share links", () => {
  it("expose only the album's re-encoded copies, and stop when revoked", async () => {
    const inside = await me.upload("inside");
    const outside = await me.upload("outside");
    const album = (await (await me.send("/api/albums", { title: "Trip" })).json()) as Album;
    await me.send("/api/photos/bulk", { ids: [inside.id], action: "album-add", albumId: album.id });
    const { shareToken } = (await (await me.send(`/api/albums/${album.id}`, { shared: true }, "PATCH")).json()) as Album;
    const base = `/api/share/${shareToken}`;

    const shared = (await (await anyone.call(base)).json()) as { title: string; photos: SharedPhoto[] };
    expect(shared.title).toBe("Trip");
    expect(shared.photos).toEqual([
      { id: inside.id, kind: "image", width: 40, height: 30, takenAt: "2024-05-01T10:00:00", description: "" },
    ]);
    const status = async (path: string) => (await anyone.call(base + path)).status;
    expect(await status(`/media/${inside.id}/preview`)).toBe(200);
    expect(await status(`/media/${inside.id}/original`)).toBe(404);
    expect(await status(`/media/${outside.id}/preview`)).toBe(404);

    await me.send("/api/photos/bulk", { ids: [inside.id], action: "trash" });
    expect(await status(`/media/${inside.id}/preview`)).toBe(404);
    await me.send("/api/photos/bulk", { ids: [inside.id], action: "restore" });
    await me.send(`/api/albums/${album.id}`, { shared: false }, "PATCH");
    expect(await status("")).toBe(404);
    expect(await status(`/media/${inside.id}/preview`)).toBe(404);
  });

  it("deleting an album keeps its photos", async () => {
    const { id } = await me.upload("a");
    const album = (await (await me.send("/api/albums", { title: "Trip" })).json()) as Album;
    await me.send("/api/photos/bulk", { ids: [id], action: "album-add", albumId: album.id });
    expect(await me.names(`album=${album.id}`)).toEqual(["a"]);
    await me.call(`/api/albums/${album.id}`, { method: "DELETE" });
    expect(await me.names()).toEqual(["a"]);
  });
});

it("parses byte ranges", () => {
  expect(parseRange(null, 100)).toBeNull();
  expect(parseRange("bytes=0-", 100)).toEqual({ offset: 0, length: 100 });
  expect(parseRange("bytes=90-500", 100)).toEqual({ offset: 90, length: 10 });
  expect(parseRange("bytes=-10", 100)).toEqual({ offset: 90, length: 10 });
  expect(parseRange("bytes=100-", 100)).toBe("invalid");
});
