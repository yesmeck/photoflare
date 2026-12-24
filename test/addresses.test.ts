import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Passkey } from "../src/shared";
import { createInvite } from "../src/worker/auth";
import { addresses } from "../src/worker/addresses";
import { Authenticator, Client, reset } from "./helpers";

const OLD = "https://photos.old.test";
const NEW = "https://photos.new.test";
const vars = { ADDRESSES: `${OLD}, ${NEW}` };
const at = (origin: string, using: Record<string, string> = vars) => Client.at(origin, using);
const made = async (origin: string) => Object.assign(await Authenticator.create(), { rpId: new URL(origin).hostname });
const whoami = async (client: Client) => (await client.json<{ user: { id: string } | null }>("/api/session")).user?.id;
const message = async (res: Response) => ((await res.json()) as { error: string }).error;

let owner: Client;
let key: Authenticator;
beforeEach(async () => {
  await reset();
  owner = at(OLD);
  key = await made(OLD);
  expect((await key.register(owner, { token: await createInvite(env, "Owner", "owner"), name: "Ada" })).status).toBe(200);
});

/** The one-time part of the link that takes `client` to `to`. */
async function move(client: Client, to = NEW): Promise<string> {
  const res = await client.send("/api/account/move", { to });
  expect(res.status).toBe(200);
  const { url } = (await res.json()) as { url: string };
  expect(url.startsWith(`${to}/join/`)).toBe(true);
  return url.slice(`${to}/join/`.length);
}

describe("moving to another address", () => {
  it("adds a passkey there to the same account, and both addresses keep working", async () => {
    const photo = await owner.upload("a");
    const token = await move(owner);
    const there = at(NEW);
    expect(await there.json(`/api/invites/${token}`)).toEqual({ name: "Ada", enrolled: true, username: null });
    const second = await made(NEW);
    expect((await second.register(there, { token, name: "Someone else" })).status).toBe(200);
    expect(await whoami(there)).toBe("owner");
    expect((await there.list()).photos.map((p) => p.id)).toEqual([photo.id]);
    expect(await env.DB.prepare("SELECT count(*) AS n FROM users").first("n")).toBe(1);

    for (const [passkey, origin] of [[key, OLD], [second, NEW]] as const) {
      const again = at(origin);
      expect((await passkey.login(again)).status).toBe(200);
      expect(await whoami(again)).toBe("owner");
    }
    expect((await there.json<Passkey[]>("/api/account/passkeys")).map((p) => p.label))
      .toEqual(["Test device at photos.old.test", "Test device at photos.new.test"]);
  });

  it("uses each passkey only at its own address", async () => {
    expect((await key.login(at(NEW))).status).toBe(401);
    // A page elsewhere that passes on what a passkey signed for it.
    expect((await key.login(at(NEW), OLD)).status).toBe(401);
    expect((await key.login(at(OLD), NEW)).status).toBe(401);
  });

  it("gives a link that works once, for fifteen minutes, and is stored as a hash", async () => {
    const token = await move(owner);
    const row = (await env.DB.prepare("SELECT * FROM invites").first<{ token_hash: string; user_id: string; expires_at: number }>())!;
    expect(row.user_id).toBe("owner");
    expect(row.token_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(row)).not.toContain(token);
    expect(Math.round((row.expires_at - Date.now()) / 60_000)).toBe(15);

    expect((await (await made(NEW)).register(at(NEW), { token, name: "x" })).status).toBe(200);
    expect((await (await made(NEW)).register(at(NEW), { token, name: "x" })).status).toBe(404);

    const late = await move(owner);
    await env.DB.prepare("UPDATE invites SET expires_at = ?").bind(Date.now() - 1).run();
    expect((await at(NEW).call(`/api/invites/${late}`)).status).toBe(404);
    expect((await (await made(NEW)).register(at(NEW), { token: late, name: "x" })).status).toBe(404);
  });

  it("refuses a link that expires while the passkey is being made", async () => {
    const token = await move(owner);
    const there = at(NEW);
    const second = await made(NEW);
    const { challenge } = (await (await there.send("/api/auth/register/options", { token, name: "x" })).json()) as { challenge: string };
    await env.DB.prepare("UPDATE invites SET expires_at = ?").bind(Date.now() - 1).run();
    const response = await second.attest(challenge, NEW);
    expect((await there.send("/api/auth/register/verify", { response, label: "x" })).status).toBe(404);
    expect(await env.DB.prepare("SELECT count(*) AS n FROM passkeys").first("n")).toBe(1);
  });

  it("refuses someone who is signed in to another account", async () => {
    const bob = at(NEW);
    const bobsKey = await made(NEW);
    await bobsKey.register(bob, { token: await createInvite(env, "Bob", null), name: "Bob" });
    const bobsId = await whoami(bob);
    const token = await move(owner);
    const refused = await (await made(NEW)).register(bob, { token, name: "x" });
    expect(refused.status).toBe(409);
    expect(await message(refused)).toContain("signed in as Bob");
    expect(await whoami(bob)).toBe(bobsId);
    // The link is still there for the person it belongs to.
    expect((await (await made(NEW)).register(at(NEW), { token, name: "x" })).status).toBe(200);
  });

  it("only goes to a configured address, for someone signed in with a passkey", async () => {
    for (const to of ["https://evil.test", `${NEW}.evil.test`, `${NEW}/`, "http://photos.new.test", OLD, "javascript:alert(1)"]) {
      expect((await owner.send("/api/account/move", { to })).status, to).toBe(400);
    }
    expect((await at(OLD).send("/api/account/move", { to: NEW })).status).toBe(401);
    expect((await owner.send("/api/account/move", { to: NEW }, "POST", { origin: NEW })).status).toBe(403);
    expect(await env.DB.prepare("SELECT count(*) AS n FROM invites").first("n")).toBe(0);
    await env.DB.prepare("UPDATE users SET status = 'blocked' WHERE id = 'owner'").run();
    expect((await owner.send("/api/account/move", { to: NEW })).status).toBe(401);
  });

  it("can't be used as an invitation to an album, nor the other way round", async () => {
    const token = await move(owner);
    expect((await owner.send(`/api/album-invites/${token}`)).status).toBe(404);
    const album = (await (await owner.send("/api/albums", { title: "Trip" })).json()) as { id: string };
    const invite = (await (await owner.send(`/api/albums/${album.id}/invites`, { name: "Bob" })).json()) as { token: string };
    expect((await (await made(NEW)).register(at(NEW), { token: invite.token, name: "x" })).status).toBe(404);
  });

  it("isn't open to a connected app", async () => {
    const verifier = "v";
    const challenge = [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)))].map((b) => b.toString(16).padStart(2, "0")).join("");
    const { code } = (await (await owner.send("/api/devices", { name: "Phone", challenge })).json()) as { code: string };
    const { token } = (await (await at(OLD).send("/api/devices/connect", { code, verifier })).json()) as { token: string };
    const refused = await at(OLD).send("/api/account/move", { to: NEW }, "POST", { authorization: `Bearer ${token}` });
    expect(refused.status).toBe(403);
  });
});

describe("the ADDRESSES setting", () => {
  it("keeps passkeys to the listed addresses and says where to go", async () => {
    const elsewhere = at("https://preview.old.test");
    const refused = await elsewhere.send("/api/auth/login/options");
    expect(refused.status).toBe(403);
    expect(await message(refused)).toContain(NEW);
    const token = await createInvite(env, "Owner", "owner");
    expect((await elsewhere.send("/api/auth/register/options", { token, name: "x" })).status).toBe(403);
    // Claiming to be a listed address doesn't help.
    expect((await elsewhere.send("/api/auth/login/options", {}, "POST", { origin: NEW })).status).toBe(403);
  });

  it("is listed for the sign-in page", async () => {
    expect(await at(NEW).json("/api/addresses")).toEqual([OLD, NEW]);
    expect(await new Client().json("/api/addresses")).toEqual([]);
  });

  it("may be left out, and then only the address in use counts", async () => {
    const client = at(NEW, { ADDRESSES: "" });
    const passkey = await made(NEW);
    expect((await passkey.register(client, { token: await createInvite(env, "Owner", "owner"), name: "x" })).status).toBe(200);
    expect((await passkey.login(at(NEW, { ADDRESSES: "" }))).status).toBe(200);
    expect((await client.send("/api/account/move", { to: OLD })).status).toBe(400);
  });

  it("closes sign-in rather than guess when it is wrong", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    for (const wrong of ["photos.new.test", "http://photos.new.test", `${NEW}/path`, "https://*.new.test/x", `${OLD}, nonsense`]) {
      const res = await at(NEW, { ADDRESSES: wrong }).send("/api/auth/login/options");
      expect(res.status, wrong).toBe(500);
      expect(await message(res)).toContain("ADDRESSES");
    }
    log.mockRestore();
    expect(addresses({ ...env, ADDRESSES: `${NEW}/\n${NEW} http://localhost:5173,http://a.localhost:1` } as Env))
      .toEqual([NEW, "http://localhost:5173", "http://a.localhost:1"]);
  });
});
