/**
 * Passwords, next to passkeys. The slow part of hashing doesn't fit in a Worker's CPU time, so the browser does it: it
 * sends a key made with Argon2id, and only a hash of that key is stored. Someone with a copy of the database can't sign
 * in with it, and has to go through Argon2id for every guess, just as if the server had done it.
 *
 * It also means that the server never sees a password, so its length and the common ones are checked in the browser.
 */
import type { Context } from "hono";
import { getCookie, setCookie } from "hono/cookie";
import { HTTPException } from "hono/http-exception";
import type { KeyRecipe, PasswordInfo } from "../shared";
import {
  cookieOptions, findInvite, hashToken, joinable, randomToken, redeem, requireKnownAddress, sessionHash, startSession,
  type AppEnv, type Session,
} from "./auth";
import { CLAIMABLE, notClaimable } from "./installation";

type Ctx = Context<AppEnv>;

/** Argon2id with 64 MiB and 3 passes, several times what OWASP asks for. Raising it only affects passwords set from then on. */
export const KDF = "argon2id$m=65536,t=3,p=1";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
/** Within this time after signing in, changing the password doesn't take the current one. */
const RECENT = 15 * MINUTE;
/** This many wrong passwords in a row cost nothing. Then the wait doubles from a minute up to an hour, and never ends in a lockout. */
const FREE_TRIES = 5;

const KNOWN = "photos_known";

const fail = (status: 401 | 403 | 409 | 429, message: string): never => {
  throw new HTTPException(status, { message });
};

const hex = (bytes: ArrayBuffer) => [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");

async function keyed(secret: string, text: string): Promise<string> {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(await crypto.subtle.sign("HMAC", key, encoder.encode(text)));
}

const same = (a: string, b: string) => {
  const encoder = new TextEncoder();
  const [x, y] = [encoder.encode(a), encoder.encode(b)];
  return x.length === y.length && crypto.subtle.timingSafeEqual(x, y);
};

/** Made from the username, so an unknown one gets a salt too, and always the same. */
const saltFor = (secret: string, username: string) => keyed(secret, `salt:${username}`);

interface Stored {
  user_id: string;
  key_hash: string;
  kdf: string;
  salt: string;
}

async function find(env: Env, username: string): Promise<{ secret: string; stored: Stored | null }> {
  const [installation, password] = await env.DB.batch([
    env.DB.prepare("SELECT secret FROM installation"),
    env.DB.prepare(
      `SELECT p.user_id, p.key_hash, p.kdf, p.salt FROM passwords p JOIN users u ON u.id = p.user_id
       WHERE p.username = ? AND u.status = 'active'`,
    ).bind(username),
  ]);
  return { secret: (installation!.results[0] as { secret: string }).secret, stored: (password!.results[0] as Stored | undefined) ?? null };
}

/** How to turn a password into a key. Says nothing about whether the username exists. */
export async function recipe(c: Ctx, username: string): Promise<KeyRecipe & { current: KeyRecipe }> {
  requireKnownAddress(c);
  const { secret, stored } = await find(c.env, username);
  const current = { kdf: KDF, salt: await saltFor(secret, username) };
  return { kdf: stored?.kdf ?? current.kdf, salt: stored?.salt ?? current.salt, current };
}

// ---- Guessing ----

/** Counted before the password is looked at, in one statement, so that many tries at once don't get past it. */
async function countTry(env: Env, who: string): Promise<void> {
  const now = Date.now();
  const counted = await env.DB.prepare(
    `INSERT INTO password_attempts (who, failed, wait_until, last_at) VALUES (?1, 1, 0, ?2)
     ON CONFLICT (who) DO UPDATE SET
       failed = CASE WHEN last_at < ?2 - ${DAY} THEN 1 ELSE failed + 1 END,
       wait_until = CASE WHEN last_at < ?2 - ${DAY} OR failed + 1 < ${FREE_TRIES} THEN 0
         ELSE ?2 + min(60, 1 << min(failed + 1 - ${FREE_TRIES}, 6)) * ${MINUTE} END,
       last_at = ?2
     WHERE wait_until <= ?2 RETURNING failed`,
  )
    .bind(who, now)
    .first();
  if (counted) return;
  const until = (await env.DB.prepare("SELECT wait_until FROM password_attempts WHERE who = ?").bind(who).first<number>("wait_until")) ?? now;
  const minutes = Math.max(1, Math.ceil((until - now) / MINUTE));
  fail(429, `Too many wrong passwords. Wait ${minutes === 1 ? "a minute" : `${minutes} minutes`}, or sign in with a passkey or a link.`);
}

const forgetTries = (env: Env, who: string) => env.DB.prepare("DELETE FROM password_attempts WHERE who = ?").bind(who);

/**
 * Marks a browser that has been in this account. Its tries are counted apart from everyone else's, so a stranger who
 * keeps guessing can't make its owner wait. It opens nothing by itself.
 */
async function rememberBrowser(c: Ctx, userId: string, secret: string): Promise<void> {
  const id = randomToken();
  setCookie(c, KNOWN, `${id}.${await keyed(secret, `browser:${userId}:${id}`)}`, { ...cookieOptions(c), maxAge: (365 * DAY) / 1000 });
}

async function whoTries(c: Ctx, username: string, userId: string | null, secret: string): Promise<string> {
  const [id = "", mark = ""] = (getCookie(c, KNOWN) ?? "").split(".");
  const known = same(mark, await keyed(secret, `browser:${userId ?? ""}:${id}`));
  // Unknown names share a limited number of counters: a password typed in the wrong field must not be kept.
  const unknown = `unknown:${(await keyed(secret, `unknown:${username}`)).slice(0, 4)}`;
  return userId === null ? unknown : known ? `browser:${id}` : `user:${userId}`;
}

// ---- Signing in ----

export async function signIn(c: Ctx, username: string, key: string): Promise<void> {
  requireKnownAddress(c);
  const { secret, stored } = await find(c.env, username);
  const who = await whoTries(c, username, stored?.user_id ?? null, secret);
  await countTry(c.env, who);
  const right = same(await hashToken(key), stored?.key_hash ?? "0".repeat(64));
  if (!right || !stored) return fail(401, "That username and password don’t match.");
  await c.env.DB.batch([
    forgetTries(c.env, who),
    c.env.DB.prepare("UPDATE passwords SET last_used_at = ? WHERE user_id = ?").bind(Date.now(), stored.user_id),
  ]);
  await startSession(c, stored.user_id, null);
  await rememberBrowser(c, stored.user_id, secret);
}

// ---- Your own password ----

const isRecent = (user: Session) => Date.now() - user.signedInAt < RECENT;

export async function info(env: Env, user: Session): Promise<PasswordInfo> {
  const row = await env.DB.prepare("SELECT username, last_used_at, changed_at, by_admin FROM passwords WHERE user_id = ?")
    .bind(user.id)
    .first<{ username: string; last_used_at: number | null; changed_at: number; by_admin: number }>();
  return {
    username: row?.username ?? null, lastUsedAt: row?.last_used_at ?? null, changedAt: row?.changed_at ?? null,
    byAdmin: row?.by_admin === 1, confirmed: isRecent(user),
  };
}

/** A browser left signed in isn't enough to change how someone gets in: they signed in just now, or know the current password. */
async function confirm(c: Ctx, currentKey: string | null): Promise<void> {
  const { user } = c.var;
  if (isRecent(user)) return;
  if (currentKey === null) return fail(403, "Enter your current password, or confirm with a passkey first.");
  const who = `confirm:${user.id}`;
  await countTry(c.env, who);
  const stored = await c.env.DB.prepare("SELECT key_hash FROM passwords WHERE user_id = ?").bind(user.id).first<string>("key_hash");
  if (!same(await hashToken(currentKey), stored ?? "0".repeat(64)) || !stored) return fail(403, "The current password isn’t right.");
  await forgetTries(c.env, who).run();
}

export interface NewPassword {
  username: string;
  key: string;
  kdf: string;
}

/** `from` is where the permission comes from; the password is only stored while that is still there. */
async function insertion(env: Env, userId: string, password: NewPassword, byAdmin: boolean, from: { sql: string; values: unknown[] }) {
  // The browser may still run an older version of the app.
  if (password.kdf !== KDF) return fail(409, "Photoflare was updated. Reload the page and try again.");
  const { secret } = await find(env, password.username);
  const statement = env.DB.prepare(
    `INSERT INTO passwords (user_id, username, kdf, salt, key_hash, by_admin, changed_at) SELECT ?, ?, ?, ?, ?, ?, ? ${from.sql}
     ON CONFLICT (user_id) DO UPDATE SET username = excluded.username, kdf = excluded.kdf, salt = excluded.salt,
       key_hash = excluded.key_hash, by_admin = excluded.by_admin, changed_at = excluded.changed_at, last_used_at = NULL`,
  ).bind(userId, password.username, password.kdf, await saltFor(secret, password.username), await hashToken(password.key), byAdmin ? 1 : 0, Date.now(), ...from.values);
  return { statement, secret };
}

/** The one thing that anyone who may set a password learns about others: that a username is in use. */
const explainTaken = (err: Error): never => {
  if (/UNIQUE constraint failed: passwords\.username/.test(err.message)) return fail(409, "That username is taken. Choose another one.");
  throw err;
};

/**
 * What a replaced password has to end: other browsers, links into the account and codes for apps that aren't used yet.
 * Comes before the new password in the same transaction, and `when` says whether there is anything to replace.
 */
const endOthers = (env: Env, userId: string, except: string, when: { sql: string; values: unknown[] }) => [
  env.DB.prepare(`DELETE FROM sessions WHERE user_id = ? AND token_hash <> ? AND ${when.sql}`).bind(userId, except, ...when.values),
  env.DB.prepare(`DELETE FROM password_sessions WHERE user_id = ? AND token_hash <> ? AND ${when.sql}`).bind(userId, except, ...when.values),
  env.DB.prepare(`DELETE FROM device_codes WHERE user_id = ? AND ${when.sql}`).bind(userId, ...when.values),
];

/** Sets or changes it, for someone who is signed in. Changing it signs out their other browsers. */
export async function change(c: Ctx, password: NewPassword, currentKey: string | null): Promise<void> {
  requireKnownAddress(c);
  await confirm(c, currentKey);
  const { env, var: { user } } = c;
  const { statement, secret } = await insertion(env, user.id, password, false, { sql: "WHERE true", values: [] });
  const replaced = { sql: "EXISTS (SELECT 1 FROM passwords WHERE user_id = ?)", values: [user.id] };
  await env.DB.batch([
    ...endOthers(env, user.id, await sessionHash(c), replaced),
    env.DB.prepare(`DELETE FROM invites WHERE user_id = ? AND ${replaced.sql}`).bind(user.id, user.id),
    statement,
  ]).catch(explainTaken);
  await rememberBrowser(c, user.id, secret);
}

/** Also signs out the other browsers that used it. Stays when there is no passkey, or the account would be locked out. */
export async function remove(c: Ctx, currentKey: string | null): Promise<void> {
  await confirm(c, currentKey);
  const { env, var: { user } } = c;
  const [, removed] = await env.DB.batch([
    env.DB.prepare(
      `DELETE FROM password_sessions WHERE user_id = ?1 AND token_hash <> ?2 AND EXISTS (SELECT 1 FROM passkeys WHERE user_id = ?1)`,
    ).bind(user.id, await sessionHash(c)),
    env.DB.prepare(`DELETE FROM passwords WHERE user_id = ?1 AND EXISTS (SELECT 1 FROM passkeys WHERE user_id = ?1)`).bind(user.id),
  ]);
  if (removed!.meta.changes === 0) fail(409, "Add a passkey before removing your password.");
}

// ---- With a link, or as the first person ----

/** Joins with a password instead of a passkey, or sets a new one for the account that the link is for. */
export async function join(c: Ctx, token: string, name: string, password: NewPassword): Promise<void> {
  requireKnownAddress(c);
  const invite = await findInvite(c.env, token);
  await joinable(c, invite);
  const userId = invite.user_id ?? crypto.randomUUID();
  const live = { sql: "FROM invites WHERE token_hash = ? AND expires_at > ?", values: [invite.token_hash, Date.now()] };
  const { statement, secret } = await insertion(c.env, userId, password, invite.user_id !== null && invite.by_admin === 1, live);
  // A link from the admin always ends the others, so that its owner notices if it wasn't them who used it.
  const when = {
    sql: `EXISTS (SELECT 1 ${live.sql}) AND (EXISTS (SELECT 1 FROM passwords WHERE user_id = ?) OR EXISTS (SELECT 1 FROM invites WHERE token_hash = ? AND by_admin = 1))`,
    values: [...live.values, userId, invite.token_hash],
  };
  await redeem(c, { userId, name, live, first: endOthers(c.env, userId, "", when), credential: statement, passkeyId: null, token: invite.token_hash })
    .catch(explainTaken);
  await rememberBrowser(c, userId, secret);
}

/** The first account of a new installation, which is the admin's. */
export async function claim(c: Ctx, name: string, password: NewPassword): Promise<void> {
  requireKnownAddress(c);
  const live = { sql: CLAIMABLE, values: [Date.now()] };
  const { statement, secret } = await insertion(c.env, "owner", password, false, live);
  await redeem(c, { userId: "owner", name, live, first: [], credential: statement, passkeyId: null, token: null, refuse: notClaimable });
  await rememberBrowser(c, "owner", secret);
}
