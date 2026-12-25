import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { KeyRecipe, PasswordInfo } from "../src/shared";
import { createInvite, networkOf } from "../src/worker/auth";
import { purge } from "../src/worker/library";
import { KDF } from "../src/worker/passwords";
import { Authenticator, Client, keyFor, passwordLogin, reset, signedIn } from "./helpers";

const PASSWORD = "plum tractor eleven moths";
const OTHER = "quiet harbour under glass";
const whoami = async (client: Client) => (await client.json<{ user: { id: string; name: string } | null }>("/api/session")).user;
const message = async (res: Response) => ((await res.json()) as { error: string }).error;
const info = (client: Client) => client.json<PasswordInfo>("/api/account/password");
const count = (table: string) => env.DB.prepare(`SELECT count(*) AS n FROM ${table}`).first<number>("n");

beforeEach(reset);

async function join(client: Client, token: string, username: string, password = PASSWORD, name = "Ana") {
  return client.send("/api/auth/password/join", { token, name, ...(await keyFor(client, username, password)) });
}
/** Someone who joined with a password. */
async function member(username = "ana", password = PASSWORD) {
  const client = new Client();
  expect((await join(client, await createInvite(env, username, null), username, password, username)).status).toBe(200);
  return { client, user: (await whoami(client))! };
}
async function set(client: Client, username: string, password: string, current?: string) {
  const currentKey = current === undefined ? undefined : (await keyFor(client, (await info(client)).username ?? username, current)).key;
  return client.send("/api/account/password", { ...(await keyFor(client, username, password)), currentKey }, "PUT");
}
/** As if everyone had signed in a while ago. */
const later = () => env.DB.batch([
  env.DB.prepare("UPDATE sessions SET expires_at = expires_at - 16 * 60000"),
  env.DB.prepare("UPDATE password_sessions SET expires_at = expires_at - 16 * 60000"),
]);
const linkFrom = async (client: Client) => ((await (await client.send("/api/account/link")).json()) as { token: string }).token;

describe("signing in with a password", () => {
  it("accepts the right one, from any browser, and nothing else", async () => {
    const { user } = await member();
    const there = new Client();
    expect((await passwordLogin(there, "ana", PASSWORD)).status).toBe(200);
    expect(await whoami(there)).toEqual(user);
    expect((await passwordLogin(new Client(), "  ANA ", PASSWORD)).status).toBe(200);
    for (const wrong of ["", PASSWORD.toUpperCase(), `${PASSWORD} `, OTHER]) {
      const client = new Client();
      expect((await passwordLogin(client, "ana", wrong)).status, wrong).toBe(401);
      expect(await whoami(client)).toBeNull();
    }
  });

  it("gives the same answers for a username nobody has", async () => {
    await member();
    const ask = async (username: string) => (await (await new Client().send("/api/auth/password/options", { username })).json()) as KeyRecipe;
    const [known, unknown] = [await ask("ana"), await ask("nobody")];
    expect(Object.keys(unknown)).toEqual(Object.keys(known));
    expect(unknown.kdf).toBe(known.kdf);
    expect(unknown.salt).toMatch(/^[0-9a-f]{64}$/);
    expect(unknown.salt).not.toBe(known.salt);
    expect(await ask("nobody")).toEqual(unknown);

    const tries = async (username: string) => {
      const answers = [];
      for (let i = 0; i < 6; i++) {
        const res = await passwordLogin(new Client(), username, OTHER);
        answers.push([res.status, await message(res), res.headers.getSetCookie().length]);
      }
      return answers;
    };
    const [forKnown, forUnknown] = [await tries("ana"), await tries("nobody")];
    expect(forUnknown).toEqual(forKnown);
    expect(forKnown.map(([status]) => status)).toEqual([401, 401, 401, 401, 401, 429]);
  });

  it("keeps the salt of a username the same when an account takes it", async () => {
    const before = await keyFor(new Client(), "ana", PASSWORD);
    await member();
    expect(await keyFor(new Client(), "ana", PASSWORD)).toEqual(before);
  });

  it("still knows how an older password was made after the cost was raised", async () => {
    await member();
    await env.DB.prepare("UPDATE passwords SET kdf = 'argon2id$m=19456,t=2,p=1', salt = 'old'").run();
    const answer = (await (await new Client().send("/api/auth/password/options", { username: "ana" })).json()) as KeyRecipe & { current: KeyRecipe };
    expect(answer).toMatchObject({ kdf: "argon2id$m=19456,t=2,p=1", salt: "old", current: { kdf: KDF } });
  });

  it("lets nobody in who is blocked, and forgets the password of someone who is deleted", async () => {
    const { client, user } = await member();
    const admin = await signedIn("owner");
    await admin.send(`/api/people/${user.id}`, { blocked: true }, "PATCH");
    expect(await whoami(client)).toBeNull();
    expect(await count("password_sessions")).toBe(0);
    const refused = await passwordLogin(new Client(), "ana", PASSWORD);
    expect([refused.status, await message(refused)]).toEqual([401, "That username and password don’t match."]);
    await admin.call(`/api/people/${user.id}`, { method: "DELETE" });
    expect(await count("passwords")).toBe(0);
  });

  it("really ends the session on sign-out, and after 90 days", async () => {
    const { client } = await member();
    const cookies = new Map(client.cookies);
    await client.send("/api/logout");
    client.cookies = cookies;
    expect(await whoami(client)).toBeNull();
    const again = new Client();
    await passwordLogin(again, "ana", PASSWORD);
    await env.DB.prepare("UPDATE password_sessions SET expires_at = 1").run();
    expect(await whoami(again)).toBeNull();
    await purge(env);
    expect(await count("password_sessions")).toBe(0);
  });

  it("uses cookies as strict as those of passkeys", async () => {
    await member();
    const client = new Client();
    const cookies = (await passwordLogin(client, "ana", PASSWORD)).headers.getSetCookie();
    expect(cookies.map((c) => c.split("=")[0])).toEqual(["photos_session", "photos_known"]);
    for (const cookie of cookies) for (const part of ["HttpOnly", "SameSite=Strict", "Secure", "Path=/"]) expect(cookie).toContain(part);
  });

  it("can connect an app, which can't touch the password", async () => {
    const { client } = await member();
    const challenge = [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode("v")))].map((b) => b.toString(16).padStart(2, "0")).join("");
    const { code } = (await (await client.send("/api/devices", { name: "Phone", challenge })).json()) as { code: string };
    const { token } = (await (await new Client().send("/api/devices/connect", { code, verifier: "v" })).json()) as { token: string };
    const app = { authorization: `Bearer ${token}` };
    expect((await new Client().call("/api/photos", { headers: app })).status).toBe(200);
    for (const [method, path] of [["GET", ""], ["PUT", ""], ["DELETE", ""]]) {
      expect((await new Client().call(`/api/account/password${path}`, { method, headers: app })).status, method).toBe(403);
    }
  });
});

describe("what is stored and said", () => {
  it("can't be used to sign in, and is nowhere in answers or logs", async () => {
    const logs = (["log", "warn", "error", "info"] as const).map((name) => vi.spyOn(console, name).mockImplementation(() => {}));
    const { client } = await member();
    const { key } = await keyFor(client, "ana", PASSWORD);
    const row = (await env.DB.prepare("SELECT * FROM passwords").first<Record<string, string>>())!;
    expect(row).toMatchObject({ kdf: KDF, username: "ana" });
    expect(row.kdf).toMatch(/^argon2id\$m=65536,t=3,p=1$/);
    expect(Object.values(row)).not.toContain(key);
    for (const stolen of [row.key_hash, row.salt]) {
      expect((await new Client().send("/api/auth/password/verify", { username: "ana", key: stolen })).status).toBe(401);
    }

    const answers = [];
    for (const [path, method, body] of [
      ["/api/account/password", "GET"], ["/api/session", "GET"], ["/api/account/passkeys", "GET"],
      ["/api/auth/password/verify", "POST", { username: "ana", key }], ["/api/auth/password/verify", "POST", { username: "ana", key: "f".repeat(64) }],
      ["/api/auth/password/verify", "POST", { username: "ana", key: "short" }],
    ] as const) {
      answers.push(await (await client.call(path, { method, body: body && JSON.stringify(body) })).text());
    }
    const said = answers.join() + JSON.stringify(logs.flatMap((log) => log.mock.calls));
    for (const secret of [key, row.key_hash!, row.salt!]) expect(said).not.toContain(secret);
    for (const log of logs) log.mockRestore();
  });

  it("doesn't keep what someone types as a username", async () => {
    await passwordLogin(new Client(), "hunter2hunter2", "x");
    const { results } = await env.DB.prepare("SELECT who FROM password_attempts").all<{ who: string }>();
    expect(results).toEqual([{ who: expect.stringMatching(/^unknown:[0-9a-f]{4}$/) }]);
  });
});

describe("guessing", () => {
  /** Tries from everywhere at once, which only the limit per account can stop. */
  const guess = (username: string, password = OTHER) => passwordLogin(new Client(crypto.randomUUID()), username, password);

  it("has to wait longer and longer, also with the right password, but never forever", async () => {
    await member();
    for (let i = 0; i < 5; i++) expect((await guess("ana")).status).toBe(401);
    const refused = await guess("ana", PASSWORD);
    expect([refused.status, await message(refused)]).toEqual([429, "Too many wrong passwords. Wait a minute, or sign in with a passkey or a link."]);

    const waits = [];
    for (let i = 0; i < 9; i++) {
      await env.DB.prepare("UPDATE password_attempts SET wait_until = 0").run();
      expect((await guess("ana")).status).toBe(401);
      const until = await env.DB.prepare("SELECT wait_until FROM password_attempts").first<number>("wait_until");
      waits.push(Math.round((until! - Date.now()) / 60_000));
    }
    expect(waits).toEqual([2, 4, 8, 16, 32, 60, 60, 60, 60]);

    await env.DB.prepare("UPDATE password_attempts SET wait_until = 0").run();
    expect((await guess("ana", PASSWORD)).status).toBe(200);
    expect(await count("password_attempts")).toBe(0);
  });

  it("isn't helped by trying many at once", async () => {
    await member();
    const statuses = await Promise.all(Array.from({ length: 12 }, async () => (await guess("ana")).status));
    expect(statuses.filter((s) => s === 401)).toHaveLength(5);
    expect(statuses.filter((s) => s === 429)).toHaveLength(7);
  });

  it("by a stranger doesn't keep out a browser that was signed in before, a passkey or a link", async () => {
    const { client, user } = await member();
    const key = await Authenticator.create();
    expect((await key.register(client, {})).status).toBe(200);
    const link = await linkFrom(client);
    await client.send("/api/logout");
    for (let i = 0; i < 6; i++) await guess("ana");
    expect((await guess("ana", PASSWORD)).status).toBe(429);

    expect((await passwordLogin(client, "ana", PASSWORD)).status).toBe(200);
    expect((await key.login(new Client())).status).toBe(200);
    expect((await join(new Client(), link, "ana", OTHER)).status).toBe(200);
    expect(user.id).toBeTruthy();
  });

  it("is limited in a known browser too, and its mark is only good for that account", async () => {
    const { client } = await member();
    await member("bob");
    await client.send("/api/logout");
    for (let i = 0; i < 6; i++) await guess("bob");
    expect((await passwordLogin(client, "bob", PASSWORD)).status).toBe(429);
    client.cookies.set("photos_known", client.cookies.get("photos_known")!.replace(/^./, (c) => (c === "0" ? "1" : "0")));
    await passwordLogin(client, "ana", OTHER);
    expect(await env.DB.prepare("SELECT count(*) AS n FROM password_attempts WHERE who LIKE 'browser:%'").first("n")).toBe(0);

    const known = new Client(crypto.randomUUID());
    await passwordLogin(known, "ana", PASSWORD);
    const statuses = [];
    for (let i = 0; i < 6; i++) {
      const from = new Client(crypto.randomUUID());
      from.cookies = new Map(known.cookies);
      statuses.push((await passwordLogin(from, "ana", OTHER)).status);
    }
    expect(statuses).toEqual([401, 401, 401, 401, 401, 429]);
  });

  it("is limited per network address, whichever accounts it is about", async () => {
    const client = new Client("10.8.8.8");
    const statuses = [];
    for (let i = 0; i < 12; i++) statuses.push((await client.send("/api/auth/password/verify", { username: `user${i}`, key: "0".repeat(64) })).status);
    expect(statuses.slice(0, 10)).toEqual(Array(10).fill(401));
    expect(statuses.at(-1)).toBe(429);
    expect([networkOf("192.0.2.7"), networkOf("2001:db8:1:2:3:4:5:6"), networkOf("2001:db8:1:2::9"), networkOf("2001:db8::9"), networkOf("::1")])
      .toEqual(["192.0.2.7", "2001:db8:1:2", "2001:db8:1:2", "2001:db8:0:0", "0:0:0:0"]);
  });
});

describe("your own password", () => {
  it("is optional: an account with a passkey needs no change, and can add one", async () => {
    const key = await Authenticator.create();
    const client = new Client();
    await key.register(client, { token: await createInvite(env, "Ana", null), name: "Ana" });
    expect(await info(client)).toEqual({ username: null, lastUsedAt: null, changedAt: null, byAdmin: false, confirmed: true });
    const elsewhere = new Client();
    await key.login(elsewhere);
    expect((await set(client, "ana", PASSWORD)).status).toBe(200);
    expect(await info(client)).toMatchObject({ username: "ana" });
    // Another way in isn't a reason to sign anyone out.
    expect(await whoami(elsewhere)).not.toBeNull();
    expect((await passwordLogin(new Client(), "ana", PASSWORD)).status).toBe(200);
    expect((await key.login(new Client())).status).toBe(200);
  });

  it("takes a recent sign-in or the current password to change or remove", async () => {
    const { client } = await member();
    await (await Authenticator.create()).register(client, {});
    await later();
    expect((await info(client)).confirmed).toBe(false);
    expect((await set(client, "ana", OTHER)).status).toBe(403);
    expect((await set(client, "ana", OTHER, "wrong")).status).toBe(403);
    expect((await client.send("/api/account/password", {}, "DELETE")).status).toBe(403);
    expect((await passwordLogin(new Client(), "ana", PASSWORD)).status).toBe(200);

    expect((await set(client, "ana", OTHER, PASSWORD)).status).toBe(200);
    expect((await passwordLogin(new Client(), "ana", PASSWORD)).status).toBe(401);
    expect((await client.send("/api/account/password", { currentKey: (await keyFor(client, "ana", OTHER)).key }, "DELETE")).status).toBe(200);
    expect((await passwordLogin(new Client(), "ana", OTHER)).status).toBe(401);
  });

  it("limits guesses at the current one, without keeping its owner from signing in", async () => {
    const { client } = await member();
    await later();
    const statuses = [];
    for (let i = 0; i < 6; i++) {
      const thief = new Client(crypto.randomUUID());
      thief.cookies = new Map(client.cookies);
      statuses.push((await set(thief, "ana", OTHER, `guess ${i}`)).status);
    }
    expect(statuses).toEqual([403, 403, 403, 403, 403, 429]);
    expect((await passwordLogin(new Client(), "ana", PASSWORD)).status).toBe(200);
  });

  it("can be changed after confirming with your own passkey, not someone else's", async () => {
    const key = await Authenticator.create();
    const client = new Client();
    await key.register(client, { token: await createInvite(env, "Ana", null), name: "Ana" });
    const bobs = await Authenticator.create();
    await bobs.register(new Client(), { token: await createInvite(env, "Bob", null), name: "Bob" });
    await later();
    expect((await set(client, "ana", PASSWORD)).status).toBe(403);
    expect((await bobs.login(client, undefined, "/api/account/confirm")).status).toBe(403);
    expect((await whoami(client))!.name).toBe("Ana");
    expect((await set(client, "ana", PASSWORD)).status).toBe(403);
    const old = new Map(client.cookies);
    expect((await key.login(client, undefined, "/api/account/confirm")).status).toBe(200);
    expect((await set(client, "ana", PASSWORD)).status).toBe(200);
    client.cookies = old; // The session it replaced is over.
    expect(await whoami(client)).toBeNull();
    // What was asked for one of the two can't be answered as the other.
    const { challenge } = (await (await new Client().send("/api/auth/login/options")).json()) as { challenge: string };
    expect((await client.send("/api/account/confirm/verify", { response: await key.assert(challenge) })).status).toBe(401);
  });

  it("ends every other session, unused link and code when it is changed", async () => {
    const { client } = await member();
    const key = await Authenticator.create();
    await key.register(client, {});
    const [byPassword, byPasskey] = [new Client(), new Client()];
    await passwordLogin(byPassword, "ana", PASSWORD);
    await key.login(byPasskey);
    const link = await linkFrom(byPassword);
    await byPassword.send("/api/devices", { name: "Phone", challenge: "0".repeat(64) });
    const bob = await signedIn("bob");
    expect((await set(client, "ana.b", OTHER)).status).toBe(200);
    expect(await Promise.all([client, byPassword, byPasskey, bob].map(async (c) => (await whoami(c)) !== null))).toEqual([true, false, false, true]);
    expect((await new Client().call(`/api/invites/${link}`)).status).toBe(404);
    expect(await count("device_codes")).toBe(0);
    expect((await passwordLogin(new Client(), "ana", OTHER)).status).toBe(401);
    expect((await passwordLogin(new Client(), "ana.b", OTHER)).status).toBe(200);
  });

  it("and passkeys can't both go: the last way to sign in stays", async () => {
    const { client } = await member();
    const refused = await client.send("/api/account/password", {}, "DELETE");
    expect([refused.status, await message(refused)]).toEqual([409, "Add a passkey before removing your password."]);
    const key = await Authenticator.create();
    await key.register(client, {});
    const elsewhere = new Client();
    await passwordLogin(elsewhere, "ana", PASSWORD);

    // Both at once: only one of them can go.
    const statuses = await Promise.all([
      client.call(`/api/account/passkeys/${key.id}`, { method: "DELETE" }), client.send("/api/account/password", {}, "DELETE"),
    ].map(async (res) => (await res).status));
    expect(statuses.sort()).toEqual([200, 409]);
    expect((await count("passkeys"))! + (await count("passwords"))!).toBe(1);
  });

  it("signs out the browsers that used it when it is removed, but not the one that removes it", async () => {
    const { client } = await member();
    await (await Authenticator.create()).register(client, {});
    const elsewhere = new Client();
    await passwordLogin(elsewhere, "ana", PASSWORD);
    expect((await client.send("/api/account/password", {}, "DELETE")).status).toBe(200);
    expect(await whoami(client)).not.toBeNull();
    expect(await whoami(elsewhere)).toBeNull();
  });

  it("needs a username that is free and can be typed anywhere", async () => {
    await member();
    const { client } = await member("bob");
    const refused = await set(client, "Ana", OTHER);
    expect([refused.status, await message(refused)]).toEqual([409, "That username is taken. Choose another one."]);
    expect((await passwordLogin(new Client(), "bob", PASSWORD)).status).toBe(200);
    for (const username of ["ab", "a".repeat(31), "zoë", "a b", "-ana", "a@b", ""]) {
      expect((await client.send("/api/account/password", { username, key: "0".repeat(64), kdf: KDF }, "PUT")).status, username).toBe(400);
    }
    // An older version of the app must not store something weaker.
    expect((await client.send("/api/account/password", { username: "bob", key: "0".repeat(64), kdf: "argon2id$m=8,t=1,p=1" }, "PUT")).status).toBe(409);
  });

  it("is out of reach for others and other sites", async () => {
    const { client } = await member();
    for (const method of ["GET", "PUT", "DELETE"]) expect((await new Client().call("/api/account/password", { method })).status).toBe(401);
    expect((await new Client().send("/api/account/confirm/options")).status).toBe(401);
    const evil = { origin: "https://evil.test" };
    const body = await keyFor(client, "ana", OTHER);
    for (const [path, method] of [["/api/account/password", "PUT"], ["/api/account/password", "DELETE"], ["/api/auth/password/verify", "POST"],
      ["/api/auth/password/options", "POST"], ["/api/auth/password/join", "POST"], ["/api/account/confirm/options", "POST"]]) {
      expect((await client.send(path!, body, method, evil)).status, path).toBe(403);
    }
  });
});

describe("links", () => {
  it("let someone join with a password, once", async () => {
    const token = await createInvite(env, "Ana", null);
    const clients = [new Client(), new Client()];
    const statuses = await Promise.all(clients.map(async (client, i) => (await join(client, token, `ana${i}`)).status));
    expect(statuses.sort()).toEqual([200, 404]);
    expect([await count("users"), await count("passwords"), await count("password_sessions")]).toEqual([2, 1, 1]);
    expect((await join(new Client(), token, "ana2")).status).toBe(404);
  });

  it("stay usable when the username is taken, and add nothing", async () => {
    await member();
    const token = await createInvite(env, "Bob", null);
    expect((await join(new Client(), token, "ana")).status).toBe(409);
    expect([await count("users"), await count("passwords")]).toEqual([2, 1]);
    expect((await join(new Client(), token, "bob")).status).toBe(200);
  });

  it("from a device that is signed in set a new password for a signed-out browser", async () => {
    const { client, user } = await member();
    await later(); // Forgotten, on a device that has been signed in for long.
    const elsewhere = new Client();
    await passwordLogin(elsewhere, "ana", PASSWORD);
    const [token, spare] = [await linkFrom(client), await linkFrom(client)];
    const fresh = new Client();
    expect(await fresh.json(`/api/invites/${token}`)).toEqual({ name: "ana", enrolled: true, username: "ana" });
    expect((await join(fresh, token, "ana", OTHER, "Someone else")).status).toBe(200);
    expect(await whoami(fresh)).toEqual(user);
    expect((await passwordLogin(new Client(), "ana", PASSWORD)).status).toBe(401);
    expect((await passwordLogin(new Client(), "ana", OTHER)).status).toBe(200);
    // Whoever knew the old one is out, and so is every other link.
    expect([await whoami(client), await whoami(elsewhere)]).toEqual([null, null]);
    for (const used of [token, spare]) expect((await join(new Client(), used, "ana", PASSWORD)).status).toBe(404);
  });

  it("can still add a passkey, which changes nothing about the password", async () => {
    const { client, user } = await member();
    const other = new Client();
    expect((await (await Authenticator.create()).register(other, { token: await linkFrom(client), name: "x" })).status).toBe(200);
    expect(await whoami(other)).toEqual(user);
    expect(await whoami(client)).toEqual(user);
    expect((await passwordLogin(new Client(), "ana", PASSWORD)).status).toBe(200);
  });

  it("expire, are stored hashed, and don't work in someone else's browser", async () => {
    const { client } = await member();
    const token = await linkFrom(client);
    expect(JSON.stringify((await env.DB.prepare("SELECT * FROM invites").all()).results)).not.toContain(token);
    const bob = (await member("bob")).client;
    expect((await join(bob, token, "ana", OTHER)).status).toBe(409);
    await env.DB.prepare("UPDATE invites SET expires_at = 1").run();
    expect((await join(new Client(), token, "ana", OTHER)).status).toBe(404);
    expect((await passwordLogin(new Client(), "ana", PASSWORD)).status).toBe(200);
  });

  it("from the admin give the admin nothing, and can't be used behind the owner's back", async () => {
    const admin = await signedIn("owner");
    const key = await Authenticator.create();
    const ana = new Client();
    await key.register(ana, { token: await createInvite(env, "Ana", null), name: "Ana" });
    const { id } = (await whoami(ana))!;
    const make = async () => (await admin.send(`/api/people/${id}/link`)).json() as Promise<{ token: string }>;
    const made = await make();
    expect(Object.keys(made)).toEqual(["token"]);
    // Not in the browser where they are the admin, and there is no other way for them to set it.
    expect((await join(admin, made.token, "ana")).status).toBe(409);
    expect((await admin.send(`/api/people/${id}/password`, {}, "PUT")).status).toBe(404);

    const phone = new Client();
    expect((await join(phone, made.token, "ana")).status).toBe(200);
    expect(await whoami(ana)).toBeNull(); // Signed out, although no password was replaced.
    expect(await info(phone)).toMatchObject({ username: "ana", byAdmin: true });
    expect((await key.login(ana)).status).toBe(200);

    await (await Authenticator.create()).register(new Client(), { token: (await make()).token, name: "x" });
    expect((await ana.json<{ label: string }[]>("/api/account/passkeys")).map((p) => p.label)).toEqual(["Test device", "Test device (link from the admin)"]);
  });
});

describe("several addresses", () => {
  const [OLD, NEW] = ["https://photos.old.test", "https://photos.new.test"];
  const vars = { ADDRESSES: `${OLD}, ${NEW}` };

  it("all take the same password, and no other address does", async () => {
    const there = Client.at(OLD, vars);
    expect((await join(there, await createInvite(env, "Ana", null), "ana")).status).toBe(200);
    const id = (await whoami(there))!.id;
    const here = Client.at(NEW, vars);
    expect((await passwordLogin(here, "ana", PASSWORD)).status).toBe(200);
    expect((await whoami(here))!.id).toBe(id);
    const { key } = await keyFor(here, "ana", PASSWORD);
    const elsewhere = Client.at("https://preview.old.test", vars);
    const token = await createInvite(env, "Bob", null);
    for (const [path, body] of [["options", { username: "ana" }], ["verify", { username: "ana", key }], ["join", { token, name: "Bob", username: "bob", key, kdf: KDF }]] as const) {
      expect((await elsewhere.send(`/api/auth/password/${path}`, body)).status, path).toBe(403);
    }
  });
});
