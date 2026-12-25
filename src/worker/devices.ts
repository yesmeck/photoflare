/** Native apps: connecting one through a signed-in browser, and what it may do afterwards. */
import { HTTPException } from "hono/http-exception";
import type { Device, User } from "../shared";
import { hashToken, randomToken, type Session } from "./auth";

const CODE_MINUTES = 5;

/** The browser's half: the signed-in user lets the app that knows the challenge's secret in. */
export async function authorize(env: Env, userId: string, name: string, challenge: string): Promise<string> {
  const code = randomToken();
  await env.DB.batch([
    env.DB.prepare("DELETE FROM device_codes WHERE expires_at < ?").bind(Date.now()),
    env.DB.prepare("INSERT INTO device_codes (code_hash, user_id, challenge, name, expires_at) VALUES (?, ?, ?, ?, ?)")
      .bind(await hashToken(code), userId, challenge, name, Date.now() + CODE_MINUTES * 60_000),
  ]);
  return code;
}

/** The app's half. The code is deleted as it is read, so it works once, right or wrong. */
export async function connect(env: Env, code: string, verifier: string): Promise<{ token: string; mediaKey: string }> {
  const row = await env.DB.prepare("DELETE FROM device_codes WHERE code_hash = ? RETURNING user_id, challenge, name, expires_at")
    .bind(await hashToken(code))
    .first<{ user_id: string; challenge: string; name: string; expires_at: number }>();
  if (!row || row.expires_at < Date.now() || row.challenge !== (await hashToken(verifier))) {
    throw new HTTPException(400, { message: "That code has expired or was already used. Please connect again." });
  }
  const token = randomToken();
  const mediaKey = randomToken();
  const now = Date.now();
  const { meta } = await env.DB.prepare(
    `INSERT INTO devices (id, user_id, name, token_hash, media_hash, created_at, last_used_at)
     SELECT ?, id, ?, ?, ?, ?, ? FROM users WHERE id = ? AND status = 'active'`,
  )
    .bind(crypto.randomUUID(), row.name, await hashToken(token), await hashToken(mediaKey), now, now, row.user_id)
    .run();
  if (meta.changes === 0) throw new HTTPException(403, { message: "This account no longer has access." });
  return { token, mediaKey };
}

/** Whoever a device's token (or, for files, its media key) belongs to. */
export async function findDevice(env: Env, by: "token" | "media", secret: string): Promise<Session | null> {
  const row = await env.DB.prepare(
    `SELECT u.id, u.name, u.is_admin, d.id AS device_id FROM devices d JOIN users u ON u.id = d.user_id
     WHERE d.${by === "token" ? "token_hash" : "media_hash"} = ? AND u.status = 'active'`,
  )
    .bind(await hashToken(secret))
    .first<{ id: string; name: string; is_admin: number; device_id: string }>();
  return row && { id: row.id, name: row.name, isAdmin: row.is_admin === 1, passkeyId: null, deviceId: row.device_id, signedInAt: 0 };
}

/**
 * A lost phone must not become a way to take over the account, so apps get the library
 * and nothing that hands out access.
 */
export const allowed = (path: string) => !/^\/api\/(account|people|devices|import)(\/|$)/.test(path) || path === "/api/devices/current";

export async function touch(env: Env, id: string): Promise<void> {
  await env.DB.prepare("UPDATE devices SET last_used_at = ? WHERE id = ?").bind(Date.now(), id).run();
}

export async function list(env: Env, user: User): Promise<Device[]> {
  const { results } = await env.DB.prepare(
    "SELECT id, name, created_at AS createdAt, last_used_at AS lastUsedAt FROM devices WHERE user_id = ? ORDER BY last_used_at DESC",
  )
    .bind(user.id)
    .all<Device>();
  return results;
}

export async function remove(env: Env, userId: string, id: string): Promise<void> {
  await env.DB.prepare("DELETE FROM devices WHERE id = ? AND user_id = ?").bind(id, userId).run();
}
