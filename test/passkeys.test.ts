import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import type { Passkey } from "../src/shared";
import { createInvite } from "../src/worker/auth";
import { Authenticator, Client, reset, signedIn } from "./helpers";

const whoami = async (client: Client) => (await client.json<{ user: { id: string; name: string } | null }>("/api/session")).user;

beforeEach(reset);

/** Someone who has just joined through an invite. */
async function join(name: string) {
  const client = new Client();
  const key = await Authenticator.create();
  expect((await key.register(client, { token: await createInvite(env, name, null), name })).status).toBe(200);
  return { client, key, user: (await whoami(client))! };
}

describe("joining", () => {
  it("creates an account once per link", async () => {
    const token = await createInvite(env, "Ana", null);
    const client = new Client();
    expect(await client.json(`/api/invites/${token}`)).toEqual({ name: "Ana", enrolled: false, username: null });
    const key = await Authenticator.create();
    expect((await key.register(client, { token, name: "Ana B" })).status).toBe(200);
    expect(await whoami(client)).toMatchObject({ name: "Ana B", isAdmin: false });

    const second = new Client();
    expect((await second.call(`/api/invites/${token}`)).status).toBe(404);
    expect((await (await Authenticator.create()).register(second, { token, name: "Eve" })).status).toBe(404);
  });

  it("lets only one of two people racing for a link in", async () => {
    const token = await createInvite(env, "Ana", null);
    const people = await Promise.all([0, 1].map(async () => {
      const client = new Client();
      const key = await Authenticator.create();
      const { challenge } = (await (await client.send("/api/auth/register/options", { token, name: "X" })).json()) as { challenge: string };
      return { client, response: await key.attest(challenge) };
    }));
    const statuses = [];
    for (const { client, response } of people) {
      statuses.push((await client.send("/api/auth/register/verify", { response, label: "x" })).status);
    }
    expect(statuses).toEqual([200, 404]);
    expect(await env.DB.prepare("SELECT count(*) AS n FROM users").first("n")).toBe(2);
  });

  it("gives the admin account its first passkey, then only adds devices", async () => {
    const client = new Client();
    const key = await Authenticator.create();
    await key.register(client, { token: await createInvite(env, "Owner", "owner"), name: "Wei" });
    expect(await whoami(client)).toEqual({ id: "owner", name: "Wei", isAdmin: true });

    const other = new Client();
    await (await Authenticator.create()).register(other, { token: await createInvite(env, "Owner", "owner"), name: "Renamed" });
    expect(await whoami(other)).toMatchObject({ id: "owner", name: "Wei" });
  });

  it("refuses expired links and registration without a link", async () => {
    const token = await createInvite(env, "Ana", null);
    await env.DB.prepare("UPDATE invites SET expires_at = 1").run();
    expect((await (await Authenticator.create()).register(new Client(), { token, name: "Ana" })).status).toBe(404);
    expect((await (await Authenticator.create()).register(new Client(), {})).status).toBe(401);
  });
});

describe("signing in", () => {
  it("accepts the right passkey and nothing else", async () => {
    const { key, user } = await join("Ana");
    const client = new Client();
    expect((await key.login(client)).status).toBe(200);
    expect(await whoami(client)).toEqual(user);

    const stranger = await Authenticator.create();
    expect((await stranger.login(new Client())).status).toBe(401);
    stranger.id = key.id; // right name, wrong private key
    stranger.counter = 100;
    expect((await stranger.login(new Client())).status).toBe(401);
    expect((await key.login(new Client(), "https://evil.test")).status).toBe(401);
    key.userVerified = false;
    expect((await key.login(new Client())).status).toBe(401);
  });

  it("refuses a replayed response", async () => {
    const { key } = await join("Ana");
    const client = new Client();
    const { challenge } = (await (await client.send("/api/auth/login/options")).json()) as { challenge: string };
    const cookies = new Map(client.cookies);
    const response = await key.assert(challenge);
    expect((await client.send("/api/auth/login/verify", { response })).status).toBe(200);
    const thief = new Client();
    thief.cookies = cookies;
    expect((await thief.send("/api/auth/login/verify", { response })).status).toBe(400);
  });

  it("limits attempts", async () => {
    const client = new Client("10.9.9.9");
    let status = 0;
    for (let i = 0; i < 12; i++) status = (await client.send("/api/auth/login/options")).status;
    expect(status).toBe(429);
  });

  it("really ends the session on sign-out", async () => {
    const { client } = await join("Ana");
    const cookies = new Map(client.cookies);
    await client.send("/api/logout");
    client.cookies = cookies;
    expect(await whoami(client)).toBeNull();
  });

  it("refuses expired sessions and cross-site writes", async () => {
    const client = await signedIn("ana");
    expect((await client.send("/api/albums", { title: "x" }, "POST", { origin: "https://evil.test" })).status).toBe(403);
    await env.DB.prepare("UPDATE sessions SET expires_at = 1").run();
    expect((await client.call("/api/photos")).status).toBe(401);
  });
});

it("manages your own passkeys: add, remove (which signs it out), never the last", async () => {
  const { client, key } = await join("Ana");
  expect((await client.call(`/api/account/passkeys/${key.id}`, { method: "DELETE" })).status).toBe(409);
  const laptop = await Authenticator.create();
  expect((await laptop.register(client, {})).status).toBe(200);
  const other = new Client();
  await laptop.login(other);
  expect((await client.json<Passkey[]>("/api/account/passkeys")).map((p) => p.current)).toEqual([true, false]);

  const eve = await signedIn("eve");
  await signedIn("eve");
  expect((await eve.call(`/api/account/passkeys/${laptop.id}`, { method: "DELETE" })).status).toBe(409);
  expect((await client.call(`/api/account/passkeys/${laptop.id}`, { method: "DELETE" })).status).toBe(200);
  expect(await whoami(other)).toBeNull();
  expect(await whoami(client)).not.toBeNull();
});
