import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import type { Album, AlbumInvite, AlbumPeople, Cluster, Memory, Photo, Places, SharedPhoto } from "../src/shared";
import { purge } from "../src/worker/library";
import { Client, reset, signedIn } from "./helpers";

let ana: Client;
let bob: Client;
let cleo: Client;
let eve: Client;
let trip: Album;
let anas: Photo;
let bobs: Photo;

const add = (who: Client, ids: string[], albumId = trip.id) => who.send("/api/photos/bulk", { ids, action: "album-add", albumId });
const take = (who: Client, ids: string[], albumId = trip.id) => who.send("/api/photos/bulk", { ids, action: "album-remove", albumId });
const invite = async (name: string) =>
  ((await (await ana.send(`/api/albums/${trip.id}/invites`, { name })).json()) as { token: string }).token;
const join = async (who: Client, name: string) =>
  expect((await who.send(`/api/album-invites/${await invite(name)}`)).status).toBe(200);
const inAlbum = async (who: Client) => (await who.list(`album=${trip.id}`)).photos.map((p) => p.id).sort();
const people = (who: Client) => who.json<AlbumPeople>(`/api/albums/${trip.id}/people`);
const seen = (who: Client) => who.json<Album[]>("/api/albums");
const remove = (who: Client, person: string) => who.call(`/api/albums/${trip.id}/people/${person}`, { method: "DELETE" });
const status = async (who: Client, path: string) => (await who.call(path)).status;

/** Ana's album, with a photo of hers and one Bob added. Cleo contributes too; Eve has an account and nothing else. */
beforeEach(async () => {
  await reset();
  [ana, bob, cleo, eve] = [await signedIn("ana"), await signedIn("bob"), await signedIn("cleo"), await signedIn("eve")];
  trip = (await (await ana.send("/api/albums", { title: "Trip" })).json()) as Album;
  anas = await ana.upload("a");
  bobs = await bob.upload("b");
  await bob.send(`/api/photos/${bobs.id}`, { description: "Harbour", tags: ["secret"], favorite: true }, "PATCH");
  await add(ana, [anas.id]);
  await join(bob, "Bob");
  await join(cleo, "Cleo");
  expect((await add(bob, [bobs.id])).status).toBe(200);
});

describe("inviting", () => {
  it("shows what the link is for, and lets one person in", async () => {
    const token = await invite("Eve");
    expect(await eve.json<AlbumInvite>(`/api/album-invites/${token}`)).toEqual({
      id: trip.id, title: "Trip", owner: "ana", viaLink: false, joined: false,
    });
    expect((await people(ana)).invites).toMatchObject([{ name: "Eve" }]);
    expect(await seen(eve)).toEqual([]);

    expect(await (await eve.send(`/api/album-invites/${token}`)).json()).toEqual({ id: trip.id });
    expect(await seen(eve)).toMatchObject([{ id: trip.id, title: "Trip", owner: "ana", contributors: 3, count: 2 }]);
    expect((await people(ana)).invites).toEqual([]);
    expect((await (await signedIn("dan")).send(`/api/album-invites/${token}`)).status).toBe(404);
  });

  it("lets only one of two people racing for a link in", async () => {
    const token = await invite("Someone");
    const dan = await signedIn("dan");
    const codes = await Promise.all([eve, dan].map(async (who) => (await who.send(`/api/album-invites/${token}`)).status));
    expect(codes.sort()).toEqual([200, 404]);
    expect((await people(ana)).contributors).toHaveLength(3);
  });

  it("isn't used up by the owner or someone who is in already", async () => {
    const token = await invite("Eve");
    for (const who of [ana, bob]) expect((await who.send(`/api/album-invites/${token}`)).status).toBe(200);
    expect((await people(ana)).contributors.map((p) => p.id).sort()).toEqual(["bob", "cleo"]);
    expect((await eve.send(`/api/album-invites/${token}`)).status).toBe(200);
  });

  it("ends with the link cancelled, expired, or its album gone, and needs an account", async () => {
    const [cancelled, expired, orphan] = [await invite("one"), await invite("two"), await invite("three")];
    const pending = (await people(ana)).invites;
    await ana.call(`/api/albums/${trip.id}/invites/${pending.find((i) => i.name === "one")!.id}`, { method: "DELETE" });
    await env.DB.prepare("UPDATE album_invites SET expires_at = 1 WHERE name = 'two'").run();
    expect((await new Client().send(`/api/album-invites/${orphan}`)).status).toBe(401);
    for (const token of [cancelled, expired]) {
      expect(await status(eve, `/api/album-invites/${token}`)).toBe(404);
      expect((await eve.send(`/api/album-invites/${token}`)).status).toBe(404);
    }
    await purge(env);
    expect(await env.DB.prepare("SELECT count(*) AS n FROM album_invites").first("n")).toBe(1);
    await ana.call(`/api/albums/${trip.id}`, { method: "DELETE" });
    expect((await eve.send(`/api/album-invites/${orphan}`)).status).toBe(404);
  });
});

describe("contributors", () => {
  it("add photos everyone in the album sees, which stay in their own library", async () => {
    const both = [anas.id, bobs.id].sort();
    for (const who of [ana, bob, cleo]) expect(await inAlbum(who)).toEqual(both);
    expect(await ana.names()).toEqual(["a"]);
    expect((await ana.json<{ photos: number }>("/api/summary")).photos).toBe(1);
    expect(await bob.names()).toEqual(["b"]);
    expect(await ana.json(`/api/months?album=${trip.id}`)).toEqual([{ month: "2024-05", count: 2 }]);
    expect((await people(bob)).contributors).toEqual([{ id: "bob", name: "bob", photos: 1 }, { id: "cleo", name: "cleo", photos: 0 }]);
  });

  it("see others' photos the way a share link shows them", async () => {
    for (const who of [ana, cleo]) {
      const inList = (await who.list(`album=${trip.id}`)).photos.find((p) => p.id === bobs.id)!;
      expect(inList).toEqual({
        id: bobs.id, kind: "image", width: 40, height: 30, takenAt: "2024-05-01T10:00:00", description: "Harbour",
        filename: "", mime: "", size: 0, duration: null, lat: null, lon: null, camera: null, lens: null, exposure: null,
        favorite: false, deletedAt: null, tags: [], addedBy: "bob",
      });
      expect(await who.json(`/api/photos/${bobs.id}`)).toEqual(inList);
      expect(await status(who, `/media/${bobs.id}/original`)).toBe(404);
      const preview = await who.call(`/media/${bobs.id}/preview?download`);
      expect(preview.status).toBe(200);
      expect(preview.headers.get("content-disposition")).toBeNull();
      expect(preview.headers.get("cache-control")).toBe("private, max-age=3600");
    }
    expect(await status(bob, `/media/${bobs.id}/original`)).toBe(200);
    expect((await bob.json<Photo>(`/api/photos/${bobs.id}`)).addedBy).toBeNull();
  });

  it("can't find out more about others' photos by searching or filtering", async () => {
    const found = async (query: string) => (await ana.list(`album=${trip.id}&${query}`)).photos.map((p) => p.id);
    expect(await found("q=harbour")).toEqual([bobs.id]);
    for (const query of ["q=b.jpg", "q=secret", "tag=secret", "favorite=1", "trash=1"]) expect(await found(query), query).toEqual([]);
    expect(await found("q=fuji")).toEqual([anas.id]);
  });

  it("can't learn where others' photos were taken, from the map, an area or the photo itself", async () => {
    const world = "-180,-90,180,90";
    for (const [who, own, other] of [[ana, anas, bobs], [bob, bobs, anas]] as const) {
      expect((await who.list(`album=${trip.id}&area=${world}`)).photos.map((p) => p.id)).toEqual([own.id]);
      expect(await who.json(`/api/months?album=${trip.id}&area=${world}`)).toEqual([{ month: "2024-05", count: 1 }]);
      expect((await who.list(`area=${world}`)).photos.map((p) => p.id)).toEqual([own.id]);
      expect(await who.json<Places>("/api/places")).toMatchObject({ located: 1 });
      expect(await who.json<Cluster[]>(`/api/places/clusters?zoom=2&area=${world}`)).toMatchObject([{ count: 1, coverId: own.id }]);
      expect((await who.json<{ id: string }[]>("/api/places/unread")).map((p) => p.id)).not.toContain(other.id);
      expect((await who.send(`/api/places/${other.id}`, { lat: 5, lon: 5 }, "PUT")).status).toBe(404);
      expect(await who.json(`/api/photos/${other.id}`)).toMatchObject({ lat: null, lon: null });
    }
    expect(await cleo.json("/api/places")).toMatchObject({ located: 0, area: null, unread: 0 });
    expect(await cleo.json(`/api/places/clusters?zoom=2&area=${world}`)).toEqual([]);
    expect(await cleo.json("/api/places/unread")).toEqual([]);
    expect((await cleo.list(`album=${trip.id}&area=${world}`)).photos).toEqual([]);
  });

  it("don't get others' photos among their memories", async () => {
    const day = "2025-05-01";
    expect(await bob.json<Memory[]>(`/api/memories?date=${day}`)).toEqual([{ year: "2024", count: 1, coverId: bobs.id }]);
    expect(await cleo.json(`/api/memories?date=${day}`)).toEqual([]);
    expect((await cleo.list(`album=${trip.id}&onThisDay=${day}`)).photos).toEqual([]);
    expect((await bob.list(`album=${trip.id}&onThisDay=${day}`)).photos.map((p) => p.id)).toEqual([bobs.id]);
  });

  it("can't find others' photos by what the AI saw in them", async () => {
    await env.DB.prepare("INSERT OR REPLACE INTO photo_contents (photo_id, queued_at, words) VALUES (?, 1, ' passport beach ')").bind(bobs.id).run();
    const query = `album=${trip.id}&q=passport`;
    expect((await bob.list(query)).photos.map((p) => p.id)).toEqual([bobs.id]);
    for (const who of [ana, cleo]) {
      expect((await who.list(query)).photos).toEqual([]);
      expect(await who.json(`/api/months?${query}`)).toEqual([]);
      expect(JSON.stringify(await who.list(`album=${trip.id}`))).not.toContain("passport");
    }
  });

  it("remove their own additions only, while the owner can remove any", async () => {
    await take(bob, [anas.id]);
    await take(cleo, [anas.id, bobs.id]);
    expect(await inAlbum(ana)).toHaveLength(2);
    await take(bob, [bobs.id, anas.id]);
    expect(await inAlbum(ana)).toEqual([anas.id]);
    await add(bob, [bobs.id]);
    await take(ana, [bobs.id]);
    expect(await inAlbum(bob)).toEqual([anas.id]);
    expect(await bob.names()).toEqual(["b"]);
  });

  it("can't add, change or delete photos that aren't theirs", async () => {
    const hidden = await ana.upload("hidden");
    await add(bob, [hidden.id]);
    expect(await inAlbum(bob)).not.toContain(hidden.id);
    expect((await bob.send(`/api/photos/${anas.id}`, { description: "x", favorite: true }, "PATCH")).status).toBe(404);
    for (const [who, id] of [[bob, anas.id], [ana, bobs.id]] as const) {
      for (const op of [{ action: "trash" }, { action: "delete" }, { action: "unfavorite" }, { action: "tag", tag: "x" }]) {
        await who.send("/api/photos/bulk", { ids: [id], ...op });
      }
    }
    expect(await ana.json(`/api/photos/${anas.id}`)).toEqual(anas);
    expect(await bob.json(`/api/photos/${bobs.id}`)).toMatchObject({ favorite: true, tags: ["secret"], deletedAt: null });
    // Nor pass on someone else's photo through an album of their own.
    const own = (await (await bob.send("/api/albums", { title: "Bob's" })).json()) as Album;
    await add(bob, [anas.id], own.id);
    expect((await bob.list(`album=${own.id}`)).photos).toEqual([]);
  });

  it("can't manage the album, and don't get its share link or pending invitations", async () => {
    await invite("Eve");
    await ana.send(`/api/albums/${trip.id}`, { shared: true }, "PATCH");
    const [invited] = (await people(ana)).invites;
    for (const [method, path, body] of [
      ["PATCH", "", { title: "Mine" }], ["PATCH", "", { shared: false }], ["DELETE", "", {}], ["POST", "/invites", { name: "Friend" }],
      ["DELETE", `/invites/${invited!.id}`, {}], ["DELETE", "/people/cleo", {}],
    ] as const) {
      expect((await bob.send(`/api/albums/${trip.id}${path}`, body, method)).status, `${method} ${path}`).toBe(403);
    }
    expect(await seen(bob)).toMatchObject([{ title: "Trip", shareToken: null, viaLink: true }]);
    expect((await people(bob)).invites).toEqual([]);
    expect(await people(ana)).toMatchObject({ contributors: [{ id: "bob" }, { id: "cleo" }], invites: [{ name: "Eve" }] });
  });

  it("have what they add shown by the album's share link, never as an original", async () => {
    const { shareToken } = (await (await ana.send(`/api/albums/${trip.id}`, { shared: true }, "PATCH")).json()) as Album;
    const nobody = new Client();
    const shared = await nobody.json<{ count: number; photos: SharedPhoto[] }>(`/api/share/${shareToken}`);
    expect(shared.count).toBe(2);
    expect(shared.photos).toContainEqual({ id: bobs.id, kind: "image", width: 40, height: 30, takenAt: "2024-05-01T10:00:00", description: "Harbour" });
    expect(await status(nobody, `/api/share/${shareToken}/media/${bobs.id}/preview`)).toBe(200);
    expect(await status(nobody, `/api/share/${shareToken}/media/${bobs.id}/original`)).toBe(404);
    await remove(ana, "bob");
    expect(await status(nobody, `/api/share/${shareToken}/media/${bobs.id}/preview`)).toBe(404);
  });
});

describe("outsiders and people who left", () => {
  const refused = async (who: Client, own: string) => {
    for (const [method, path, body] of [
      ["GET", `/api/albums/${trip.id}/people`], ["PATCH", `/api/albums/${trip.id}`, { title: "x" }], ["DELETE", `/api/albums/${trip.id}`],
      ["POST", `/api/albums/${trip.id}/invites`, { name: "x" }], ["DELETE", `/api/albums/${trip.id}/people/cleo`],
      ["DELETE", `/api/albums/${trip.id}/people/me`], ["GET", `/api/photos/${anas.id}`], ["GET", `/media/${anas.id}/thumb`],
      ["GET", `/media/${anas.id}/preview`], ["GET", `/media/${anas.id}/original`],
      ["POST", "/api/photos/bulk", { ids: [own], action: "album-add", albumId: trip.id }],
      ["POST", "/api/photos/bulk", { ids: [anas.id], action: "album-remove", albumId: trip.id }],
    ] as const) {
      const res = await who.call(path, { method, body: body && JSON.stringify(body) });
      expect(res.status, `${method} ${path} ${JSON.stringify(body)}`).toBe(404);
    }
    expect(await inAlbum(who)).toEqual([]);
    expect(await who.json(`/api/months?album=${trip.id}`)).toEqual([]);
    expect(await seen(who)).toEqual([]);
  };

  it("are refused: someone who was never invited", async () => {
    await refused(eve, (await eve.upload("e")).id);
    expect(await inAlbum(ana)).toEqual([anas.id, bobs.id].sort());
  });

  it("are refused: a removed contributor, whose photos leave with them and stay theirs", async () => {
    expect((await remove(ana, "bob")).status).toBe(200);
    await refused(bob, bobs.id);
    for (const who of [ana, cleo]) {
      expect(await inAlbum(who)).toEqual([anas.id]);
      expect(await status(who, `/media/${bobs.id}/thumb`)).toBe(404);
    }
    expect(await bob.names()).toEqual(["b"]);
    expect(await status(bob, `/media/${bobs.id}/original`)).toBe(200);
    expect((await remove(ana, "bob")).status).toBe(404);
    // Coming back takes a new link, and starts empty.
    await join(bob, "Bob");
    expect(await inAlbum(bob)).toEqual([anas.id]);
  });

  it("are refused: a contributor who left, even with one of their photos in the trash", async () => {
    await bob.send("/api/photos/bulk", { ids: [bobs.id], action: "trash" });
    expect(await inAlbum(ana)).toEqual([anas.id]);
    expect((await remove(bob, "me")).status).toBe(200);
    await bob.send("/api/photos/bulk", { ids: [bobs.id], action: "restore" });
    expect(await inAlbum(ana)).toEqual([anas.id]);
    await refused(bob, bobs.id);
  });

  it("include connected apps", async () => {
    // A media key only opens files, and only those its person may see at that moment.
    const { hashToken } = await import("../src/worker/auth");
    await env.DB.prepare("INSERT INTO devices VALUES ('d', 'bob', 'Phone', 'x', ?, 1, 1)").bind(await hashToken("k".repeat(8))).run();
    const open = (variant: string) => status(new Client(), `/media/${anas.id}/${variant}?key=${"k".repeat(8)}`);
    expect([await open("thumb"), await open("original")]).toEqual([200, 404]);
    await remove(ana, "bob");
    expect(await open("thumb")).toBe(404);
  });
});

describe("when an album or account goes away", () => {
  it("deleting the album leaves everyone their photos", async () => {
    expect((await ana.call(`/api/albums/${trip.id}`, { method: "DELETE" })).status).toBe(200);
    expect(await seen(bob)).toEqual([]);
    expect(await status(bob, `/media/${anas.id}/thumb`)).toBe(404);
    expect([await ana.names(), await bob.names()]).toEqual([["a"], ["b"]]);
  });

  it("blocking pauses what someone shares and what they added, and unblocking brings it back", async () => {
    const admin = await signedIn("owner");
    const block = (id: string, blocked: boolean) => admin.send(`/api/people/${id}`, { blocked }, "PATCH");
    await block("bob", true);
    expect(await inAlbum(ana)).toEqual([anas.id]);
    expect(await seen(ana)).toMatchObject([{ count: 1 }]);
    expect(await status(cleo, `/media/${bobs.id}/thumb`)).toBe(404);
    await block("bob", false);
    expect(await inAlbum(ana)).toHaveLength(2);

    await block("ana", true);
    expect(await seen(cleo)).toEqual([]);
    expect(await inAlbum(cleo)).toEqual([]);
    expect((await add(cleo, [(await cleo.upload("c")).id])).status).toBe(404);
    expect(await status(cleo, `/media/${anas.id}/thumb`)).toBe(404);
    await block("ana", false);
    expect(await seen(cleo)).toHaveLength(1);
  });

  it("deleting a contributor's account takes only their photos out", async () => {
    const admin = await signedIn("owner");
    await admin.send("/api/people/bob", { blocked: true }, "PATCH");
    await admin.call("/api/people/bob", { method: "DELETE" });
    await purge(env);
    expect(await inAlbum(ana)).toEqual([anas.id]);
    expect((await people(ana)).contributors.map((p) => p.id)).toEqual(["cleo"]);
    expect((await env.DB.prepare("PRAGMA foreign_key_check").all()).results).toEqual([]);
  });
});
