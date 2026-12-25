import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { createInvite } from "../src/worker/auth";
import { purge } from "../src/worker/library";
import { Authenticator, Client, keyFor, reset, signedIn } from "./helpers";

type Session = { user: { id: string; name: string; isAdmin: boolean } | null; setup?: string | null };
const session = (client = new Client()) => client.json<Session>("/api/session");
const withPassword = async (client: Client, name = "Ada", username = "ada") =>
  client.send("/api/auth/password/join", { first: true, name, ...(await keyFor(client, username, "plum tractor eleven moths")) });
const withPasskey = async (client: Client, name = "Ada") => (await Authenticator.create()).register(client, { first: true, name });
const ADMIN = { id: "owner", name: "Ada", isAdmin: true };

describe("a new installation", () => {
  beforeEach(reset);

  it("makes the first person the admin, with a password or a passkey, and then is closed", async () => {
    for (const create of [withPassword, withPasskey]) {
      await reset();
      expect(await session()).toEqual({ user: null, setup: "open" });
      const first = new Client();
      expect((await create(first)).status).toBe(200);
      expect(await session(first)).toEqual({ user: ADMIN });
      expect(await session()).toEqual({ user: null, setup: null });
      expect((await withPassword(new Client(), "Eve", "eve")).status).toBe(403);
      expect((await withPasskey(new Client(), "Eve")).status).toBe(403);
      expect(await session(first)).toEqual({ user: ADMIN });
    }
  });

  it("lets only one of several people at once in", async () => {
    const people = await Promise.all(Array.from({ length: 4 }, async (_, i) => {
      const client = new Client();
      const key = await Authenticator.create();
      if (i % 2) return () => withPassword(client, `P${i}`, `person${i}`);
      const { challenge } = (await (await client.send("/api/auth/register/options", { first: true, name: `P${i}` })).json()) as { challenge: string };
      return async () => client.send("/api/auth/register/verify", { response: await key.attest(challenge), label: "x" });
    }));
    const statuses = await Promise.all(people.map(async (finish) => (await finish()).status));
    expect(statuses.sort()).toEqual([200, 403, 403, 403]);
    const [passkeys, passwords, sessions] = await Promise.all(["passkeys", "passwords", "(SELECT token_hash FROM sessions UNION ALL SELECT token_hash FROM password_sessions)"]
      .map((t) => env.DB.prepare(`SELECT count(*) AS n FROM ${t}`).first<number>("n")));
    expect([passkeys! + passwords!, sessions]).toEqual([1, 1]);
  });

  it("stays closed when every passkey and password is gone, whatever the clock says", async () => {
    await withPasskey(new Client());
    await env.DB.batch(["DELETE FROM passkeys", "DELETE FROM passwords", "UPDATE installation SET open_until = 9e15"].map((sql) => env.DB.prepare(sql)));
    expect((await session()).setup).toBeNull();
    expect((await withPassword(new Client())).status).toBe(403);
    expect((await withPasskey(new Client())).status).toBe(403);
    // The way back is a link from the terminal.
    const admin = new Client();
    await (await Authenticator.create()).register(admin, { token: await createInvite(env, "Owner", "owner"), name: "x" });
    expect((await session(admin)).user?.id).toBe("owner");
  });

  it("never opens while there are photos or albums, even if the mark that it is in use were lost", async () => {
    const owner = await signedIn("owner");
    await owner.upload("a");
    const forget = () => env.DB.batch(["DELETE FROM passkeys", "UPDATE installation SET claimed_at = NULL"].map((sql) => env.DB.prepare(sql)));
    await forget();
    expect((await session()).setup).toBeNull();
    expect((await withPassword(new Client())).status).toBe(403);
    await reset();
    await (await signedIn("owner")).send("/api/albums", { title: "x" });
    await forget();
    expect((await withPassword(new Client())).status).toBe(403);
  });

  it("closes after an hour, also halfway, and can be opened again from the dashboard", async () => {
    const client = new Client();
    const key = await Authenticator.create();
    const { challenge } = (await (await client.send("/api/auth/register/options", { first: true, name: "Ada" })).json()) as { challenge: string };
    await env.DB.prepare("UPDATE installation SET open_until = unixepoch() * 1000 - 1").run();
    expect((await client.send("/api/auth/register/verify", { response: await key.attest(challenge), label: "x" })).status).toBe(403);
    expect((await session()).setup).toBe("closed");
    expect((await withPassword(new Client())).status).toBe(403);
    expect((await withPasskey(new Client())).status).toBe(403);
    await env.DB.prepare("UPDATE installation SET open_until = unixepoch() * 1000 + 3600000").run();
    expect((await withPassword(new Client())).status).toBe(200);
  });

  it("is closed by a link from npm run admin-link too, which works all along", async () => {
    await env.DB.prepare("UPDATE installation SET open_until = 0").run();
    const admin = new Client();
    const token = await createInvite(env, "Owner", "owner");
    expect((await admin.send("/api/auth/password/join", { token, name: "Ada", ...(await keyFor(admin, "ada", "plum tractor eleven moths")) })).status).toBe(200);
    expect(await session(admin)).toEqual({ user: ADMIN });
    expect((await session()).setup).toBeNull();
  });

  it("has the limits and checks of signing in", async () => {
    const evil = { origin: "https://evil.test" };
    const body = { first: true, name: "Eve", username: "eve", key: "0".repeat(64), kdf: "argon2id$m=65536,t=3,p=1" };
    for (const path of ["/api/auth/password/join", "/api/auth/register/options"]) {
      expect((await new Client().send(path, body, "POST", evil)).status).toBe(403);
      expect((await Client.at("https://other.test", { ADDRESSES: "https://photos.test" }).send(path, body)).status).toBe(403);
      const client = new Client(crypto.randomUUID());
      let status = 0;
      for (let i = 0; i < 12; i++) status = (await client.send(path, { ...body, name: "" })).status;
      expect(status, path).toBe(429);
    }
    expect((await session()).setup).toBe("open");
  });

  it("forgets old attempts at night, not that it has an owner", async () => {
    await withPassword(new Client());
    await env.DB.prepare("INSERT INTO password_attempts VALUES ('unknown:0000', 9, 0, 1)").run();
    await purge(env);
    expect(await env.DB.prepare("SELECT count(*) AS n FROM password_attempts").first("n")).toBe(0);
    expect((await session()).setup).toBeNull();
  });
});
