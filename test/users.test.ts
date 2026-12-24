import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import type { Album, Person, PendingInvite, Photo, Summary } from "../src/shared";
import { purge } from "../src/worker/library";
import { Client, reset, signedIn } from "./helpers";

let ana: Client;
let bob: Client;
let photo: Photo;
let album: Album;

beforeEach(async () => {
  await reset();
  [ana, bob] = [await signedIn("ana"), await signedIn("bob")];
  photo = await ana.upload("a");
  await ana.send(`/api/photos/${photo.id}`, { tags: ["secret"], description: "mine" }, "PATCH");
  album = (await (await ana.send("/api/albums", { title: "Ana's" })).json()) as Album;
  await ana.send("/api/photos/bulk", { ids: [photo.id], action: "album-add", albumId: album.id });
});

const snapshot = async () => JSON.stringify([
  await ana.list(), await ana.list("trash=1"), await ana.list(`album=${album.id}`), await ana.json("/api/albums"), await ana.json("/api/summary"),
]);

describe("libraries are private", () => {
  it("needs a session everywhere", async () => {
    const nobody = new Client();
    for (const [method, path] of [
      ["GET", "/api/photos"], ["GET", "/api/summary"], ["GET", "/api/months"], ["GET", "/api/albums"], ["GET", "/api/people"],
      ["GET", "/api/account/passkeys"], ["GET", `/api/photos/${photo.id}`], ["GET", `/media/${photo.id}/original`],
      ["GET", `/media/${photo.id}/thumb`], ["POST", "/api/photos"], ["POST", "/api/photos/bulk"], ["POST", "/api/account/link"],
      ["PUT", `/api/uploads/${photo.id}/original`], ["DELETE", `/api/albums/${album.id}`], ["POST", "/api/people/invites"],
    ]) {
      expect((await nobody.call(path!, { method })).status, `${method} ${path}`).toBe(401);
    }
  });

  it("shows other people nothing", async () => {
    expect((await bob.list()).photos).toEqual([]);
    for (const query of [`album=${album.id}`, "tag=secret", "q=mine"]) expect((await bob.list(query)).photos).toEqual([]);
    expect(await bob.json("/api/albums")).toEqual([]);
    expect(await bob.json("/api/months")).toEqual([]);
    expect(await bob.json<Summary>("/api/summary")).toEqual({ photos: 0, favorites: 0, videos: 0, trash: 0, bytes: 0, tags: [], contentWaiting: null });
    for (const path of [`/api/photos/${photo.id}`, `/media/${photo.id}/thumb`, `/media/${photo.id}/original`]) {
      expect((await bob.call(path)).status, path).toBe(404);
    }
  });

  it("lets nobody change someone else's photos or albums, even knowing the ids", async () => {
    const before = await snapshot();
    const mine = (await (await bob.send("/api/albums", { title: "Bob's" })).json()) as Album;
    for (const op of [
      { action: "favorite" }, { action: "trash" }, { action: "tag", tag: "x" }, { action: "album-add", albumId: album.id },
      { action: "album-add", albumId: mine.id }, { action: "album-remove", albumId: album.id },
    ]) {
      await bob.send("/api/photos/bulk", { ids: [photo.id], ...op });
    }
    expect((await bob.send(`/api/photos/${photo.id}`, { description: "x", tags: [] }, "PATCH")).status).toBe(404);
    expect((await bob.send(`/api/albums/${album.id}`, { title: "x", shared: true }, "PATCH")).status).toBe(404);
    await bob.call(`/api/albums/${album.id}`, { method: "DELETE" });
    expect(await snapshot()).toBe(before);
    expect((await bob.list(`album=${mine.id}`)).photos).toEqual([]);

    await ana.send("/api/photos/bulk", { ids: [photo.id], action: "trash" });
    const trashed = await snapshot();
    for (const action of ["restore", "delete"]) await bob.send("/api/photos/bulk", { ids: [photo.id], action });
    expect(await snapshot()).toBe(trashed);
  });

  it("can't be written to through an unfinished upload", async () => {
    const { id } = (await (await ana.reserve("draft")).res.json()) as { id: string };
    expect((await bob.put(id, "original", new Uint8Array([1]))).status).toBe(404);
    expect((await bob.call(`/api/uploads/${id}/multipart`, { method: "POST" })).status).toBe(404);
  });

  it("lets two people keep the same file without learning about each other", async () => {
    const copy = await bob.upload("a");
    expect(copy.id).not.toBe(photo.id);
    await bob.send("/api/photos/bulk", { ids: [copy.id], action: "trash" });
    await bob.send("/api/photos/bulk", { ids: [copy.id], action: "delete" });
    expect(await (await ana.call(`/media/${photo.id}/original`)).text()).toBe("a");
  });
});

describe("the admin", () => {
  let admin: Client;
  beforeEach(async () => void (admin = await signedIn("owner")));
  const people = () => admin.json<{ people: Person[]; invites: PendingInvite[] }>("/api/people");

  it("is the only one who can manage people", async () => {
    for (const [method, path] of [
      ["GET", "/api/people"], ["POST", "/api/people/invites"], ["POST", "/api/people/ana/link"],
      ["PATCH", "/api/people/ana"], ["DELETE", "/api/people/ana"], ["DELETE", "/api/people/invites/x"],
    ]) {
      expect((await bob.call(path!, { method })).status, `${method} ${path}`).toBe(403);
    }
  });

  it("sees usage but not content", async () => {
    expect((await people()).people.find((p) => p.id === "ana")).toMatchObject({ photos: 1, bytes: 1, status: "active" });
    expect((await admin.list()).photos).toEqual([]);
    expect((await admin.call(`/media/${photo.id}/thumb`)).status).toBe(404);
  });

  it("invites and cancels", async () => {
    const { token } = (await (await admin.send("/api/people/invites", { name: "Cleo" })).json()) as { token: string };
    const [invite] = (await people()).invites;
    expect(invite!.name).toBe("Cleo");
    await admin.call(`/api/people/invites/${invite!.id}`, { method: "DELETE" });
    expect((await new Client().call(`/api/invites/${token}`)).status).toBe(404);
  });

  it("blocks reversibly: signed out, share links paused, nothing lost", async () => {
    const { shareToken } = (await (await ana.send(`/api/albums/${album.id}`, { shared: true }, "PATCH")).json()) as Album;
    const share = async () => [
      (await new Client().call(`/api/share/${shareToken}`)).status,
      (await new Client().call(`/api/share/${shareToken}/media/${photo.id}/preview`)).status,
    ];
    expect(await share()).toEqual([200, 200]);
    await admin.send("/api/people/ana", { blocked: true }, "PATCH");
    expect((await ana.call("/api/photos")).status).toBe(401);
    expect(await share()).toEqual([404, 404]);
    await admin.send("/api/people/ana", { blocked: false }, "PATCH");
    expect(await share()).toEqual([200, 200]);
    expect((await (await signedIn("ana")).list()).photos).toHaveLength(1);
  });

  it("deletes only blocked people, with all their files and nobody else's", async () => {
    const kept = await bob.upload("b");
    expect((await admin.call("/api/people/ana", { method: "DELETE" })).status).toBe(409);
    await admin.send("/api/people/ana", { blocked: true }, "PATCH");
    expect((await admin.call("/api/people/ana", { method: "DELETE" })).status).toBe(200);
    await purge(env);
    expect((await people()).people.map((p) => p.id).sort()).toEqual(["bob", "owner"]);
    expect(await env.DB.prepare("SELECT count(*) AS n FROM users WHERE id = 'ana'").first("n")).toBe(0);
    const keys = (await env.BUCKET.list()).objects.map((o) => o.key);
    expect(keys.filter((k) => k.includes(photo.id))).toEqual([]);
    expect(keys.filter((k) => k.includes(kept.id))).toHaveLength(3);
  });

  it("can't be blocked or deleted", async () => {
    expect((await admin.send("/api/people/owner", { blocked: true }, "PATCH")).status).toBe(404);
    expect((await admin.call("/api/people/owner", { method: "DELETE" })).status).toBe(409);
    expect((await admin.call("/api/photos")).status).toBe(200);
  });
});
