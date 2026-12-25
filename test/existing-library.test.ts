import { applyD1Migrations, reset as eraseEverything } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeEach, expect, it } from "vitest";
import { Client, keyFor } from "./helpers";

// Libraries made before there were passwords: none of them may offer to make the admin's account.

const before = env.TEST_MIGRATIONS.filter((m) => m.name < "0009");
const setup = async () => (await new Client().json<{ setup: string | null }>("/api/session")).setup;
const PASSKEY = "INSERT INTO passkeys (id, user_id, public_key, counter, transports, label, created_at) VALUES ('k', 'owner', x'00', 0, '[]', 'Laptop', 1)";
const PHOTO = `INSERT INTO photos (id, user_id, hash, status, kind, filename, mime, size, width, height, taken_at, created_at)
  VALUES ('p', 'owner', 'h', 'ready', 'image', 'a.jpg', 'image/jpeg', 1, 1, 1, '2024-01-01T00:00:00', 1)`;

beforeEach(async () => {
  await eraseEverything();
  await applyD1Migrations(env.DB, before);
});

for (const [what, statements, expected] of [
  ["an admin with a passkey", [PASSKEY], null],
  ["an admin whose passkeys were all removed, but who has photos", [PASSKEY, PHOTO, "DELETE FROM passkeys"], null],
  ["an album and nothing else", ["INSERT INTO albums (id, user_id, title, created_at) VALUES ('a', 'owner', 'Trip', 1)"], null],
  ["an admin who chose a name", ["UPDATE users SET name = 'Ada'"], null],
  ["someone who was invited", ["INSERT INTO users (id, name, created_at) VALUES ('b', 'Bob', 1)"], null],
  ["nothing at all, but older than an hour", ["UPDATE users SET created_at = created_at - 3700000"], "closed"],
] as const) {
  it(`stays closed with ${what}`, async () => {
    await env.DB.batch(statements.map((sql) => env.DB.prepare(sql)));
    await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
    expect(await setup()).toBe(expected);
    const client = new Client();
    const body = { first: true, name: "Eve", ...(await keyFor(client, "eve", "x")) };
    expect((await client.send("/api/auth/password/join", body)).status).toBe(403);
    expect((await client.send("/api/auth/register/options", body)).status).toBe(403);
    // Opening it by hand is for new libraries only.
    if (expected === null) {
      await env.DB.prepare("UPDATE installation SET open_until = unixepoch() * 1000 + 3600000").run();
      expect((await client.send("/api/auth/password/join", body)).status).toBe(403);
    }
    expect((await env.DB.prepare("PRAGMA foreign_key_check").all()).results).toEqual([]);
  });
}

it("opens for a brand-new one, by itself", async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  expect(await setup()).toBe("open");
});

it("keeps sessions from before, which count from when they started", async () => {
  await env.DB.batch([PASSKEY, `INSERT INTO sessions VALUES ('${"0".repeat(64)}', 'owner', 'k', 9e15)`].map((sql) => env.DB.prepare(sql)));
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  expect((await env.DB.prepare("SELECT * FROM sessions").all()).results).toHaveLength(1);
});
