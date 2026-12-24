/** Passkeys, sessions, and the one-time links that let someone in. Passwords are in passwords.ts. */
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type AuthenticatorTransport,
  type RegistrationResponseJSON,
} from "@simplewebauthn/server";
import type { Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { HTTPException } from "hono/http-exception";
import { INVITE_DAYS, MOVE_MINUTES, type User } from "../shared";
import { addresses, otherAddress, requireKnown } from "./addresses";
import { CLAIMABLE, notClaimable, setupState } from "./installation";

const SESSION = "photos_session";
const CHALLENGE = "photos_challenge";
const DAY = 24 * 60 * 60 * 1000;
const SESSION_DAYS = 90;
const CHALLENGE_MINUTES = 5;

export interface Session extends User {
  /** What this session signed in with: a passkey in a browser, or a connected app. Neither: a password. */
  passkeyId: string | null;
  deviceId: string | null;
  /** Unix ms; 0 for an app, which can't manage the account anyway. */
  signedInAt: number;
}
export type AppEnv = { Bindings: Env; Variables: { user: Session } };
type Ctx = Context<AppEnv>;

const fail = (status: 400 | 401 | 403 | 404 | 409, message: string): never => {
  throw new HTTPException(status, { message });
};

export const randomToken = () =>
  [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, "0")).join("");

export async function hashToken(token: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** An IPv4 address, or the first half of an IPv6 one. */
export function networkOf(ip: string): string {
  if (!ip.includes(":") || /^::ffff:[\d.]+$/i.test(ip)) return ip;
  const [head = "", tail] = ip.split("::");
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  const groups = tail === undefined ? left : [...left, ...Array<string>(Math.max(0, 8 - left.length - right.length)).fill("0"), ...right];
  return groups.slice(0, 4).join(":");
}

export const cookieOptions = (c: Ctx) =>
  ({ path: "/", httpOnly: true, sameSite: "Strict", secure: new URL(c.req.url).protocol === "https:" }) as const;

/** The site as the browser sees it. The cross-site check has already tied `Origin` to this host. */
function relyingParty(c: Ctx): { origin: string; id: string } {
  const origin = c.req.header("origin") ?? new URL(c.req.url).origin;
  requireKnown(c.env, origin);
  return { origin, id: new URL(origin).hostname };
}

export const requireKnownAddress = (c: Ctx): void => void relyingParty(c);

// ---- Sessions ----

export async function getSession(c: Ctx): Promise<Session | null> {
  const token = getCookie(c, SESSION);
  if (!token) return null;
  const row = await c.env.DB.prepare(
    `SELECT u.id, u.name, u.is_admin, s.passkey_id, s.expires_at FROM (
       SELECT user_id, passkey_id, expires_at FROM sessions WHERE token_hash = ?1
       UNION ALL SELECT user_id, NULL, expires_at FROM password_sessions WHERE token_hash = ?1
     ) s JOIN users u ON u.id = s.user_id WHERE s.expires_at > ?2 AND u.status = 'active'`,
  )
    .bind(await hashToken(token), Date.now())
    .first<{ id: string; name: string; is_admin: number; passkey_id: string | null; expires_at: number }>();
  return row && {
    id: row.id, name: row.name, isAdmin: row.is_admin === 1, passkeyId: row.passkey_id, deviceId: null,
    signedInAt: row.expires_at - SESSION_DAYS * DAY,
  };
}

/** What this browser's session is stored under; it may not exist. */
export const sessionHash = (c: Ctx) => hashToken(getCookie(c, SESSION) ?? "");

const endSessions = (env: Env, hash: string) => [
  env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(hash),
  env.DB.prepare("DELETE FROM password_sessions WHERE token_hash = ?").bind(hash),
];

/** Takes the place of the session this browser had. Without a passkey it is one that signed in with a password. */
export async function startSession(c: Ctx, userId: string, passkeyId: string | null): Promise<void> {
  const token = randomToken();
  const hash = await hashToken(token);
  const expires = Date.now() + SESSION_DAYS * DAY;
  await c.env.DB.batch([
    ...endSessions(c.env, await sessionHash(c)),
    passkeyId === null
      ? c.env.DB.prepare("INSERT INTO password_sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)").bind(hash, userId, expires)
      : c.env.DB.prepare("INSERT INTO sessions (token_hash, user_id, passkey_id, expires_at) VALUES (?, ?, ?, ?)").bind(hash, userId, passkeyId, expires),
  ]);
  setCookie(c, SESSION, token, { ...cookieOptions(c), maxAge: (SESSION_DAYS * DAY) / 1000 });
}

export async function endSession(c: Ctx): Promise<void> {
  if (getCookie(c, SESSION)) await c.env.DB.batch(endSessions(c.env, await sessionHash(c)));
  deleteCookie(c, SESSION, { path: "/" });
}

// ---- Challenges ----

interface Challenge {
  challenge: string;
  user_id: string | null;
  invite_hash: string | null;
  name: string | null;
}

async function saveChallenge(c: Ctx, value: Challenge): Promise<void> {
  const id = randomToken();
  await c.env.DB.prepare(
    "INSERT INTO challenges (id, challenge, user_id, invite_hash, name, expires_at) VALUES (?, ?, ?, ?, ?, ?)",
  )
    .bind(id, value.challenge, value.user_id, value.invite_hash, value.name, Date.now() + CHALLENGE_MINUTES * 60_000)
    .run();
  setCookie(c, CHALLENGE, id, { ...cookieOptions(c), maxAge: CHALLENGE_MINUTES * 60 });
}

/** Deleting and reading in one statement means a challenge can never be used twice. */
async function takeChallenge(c: Ctx): Promise<Challenge> {
  const row = await c.env.DB.prepare("DELETE FROM challenges WHERE id = ? RETURNING *")
    .bind(getCookie(c, CHALLENGE) ?? "")
    .first<Challenge & { expires_at: number }>();
  deleteCookie(c, CHALLENGE, { path: "/" });
  return row && row.expires_at > Date.now() ? row : fail(400, "That took too long. Please try again.");
}

// ---- Signing in ----

/** With `user`, for someone who is signed in to show once more that it's them. Then only their own passkeys will do. */
export async function loginOptions(c: Ctx, user: User | null = null) {
  const { results } = await c.env.DB.prepare("SELECT id, transports FROM passkeys WHERE user_id = ?").bind(user?.id ?? "").all<{ id: string; transports: string }>();
  const options = await generateAuthenticationOptions({
    rpID: relyingParty(c).id,
    userVerification: "required",
    allowCredentials: user ? results.map((p) => ({ id: p.id, transports: JSON.parse(p.transports) as AuthenticatorTransport[] })) : undefined,
  });
  await saveChallenge(c, { challenge: options.challenge, user_id: user?.id ?? null, invite_hash: null, name: null });
  return options;
}

export async function finishLogin(c: Ctx, response: AuthenticationResponseJSON, user: User | null = null): Promise<void> {
  const refuse = () => fail(user ? 403 : 401, "That passkey isn’t registered here, or access was removed.");
  const expected = await takeChallenge(c);
  if (expected.user_id !== (user?.id ?? null)) return refuse();
  const passkey = await c.env.DB.prepare(
    `SELECT p.* FROM passkeys p JOIN users u ON u.id = p.user_id WHERE p.id = ? AND u.status = 'active'`,
  )
    .bind(String(response.id))
    .first<{ id: string; user_id: string; public_key: ArrayBuffer | number[]; counter: number; transports: string }>();
  if (!passkey || (user && passkey.user_id !== user.id)) return refuse();

  const rp = relyingParty(c);
  const result = await verifyAuthenticationResponse({
    response,
    expectedChallenge: expected.challenge,
    expectedOrigin: rp.origin,
    expectedRPID: rp.id,
    requireUserVerification: true,
    credential: {
      id: passkey.id,
      publicKey: new Uint8Array(passkey.public_key),
      counter: passkey.counter,
      transports: JSON.parse(passkey.transports) as AuthenticatorTransport[],
    },
  }).catch((err: Error) => {
    console.warn(JSON.stringify({ message: "passkey rejected", reason: err.message }));
    return null;
  });
  if (!result?.verified) return refuse();
  await c.env.DB.prepare("UPDATE passkeys SET counter = ?, last_used_at = ? WHERE id = ?")
    .bind(result.authenticationInfo.newCounter, Date.now(), passkey.id)
    .run();
  await startSession(c, passkey.user_id, passkey.id);
}

// ---- One-time links ----

/** With a `userId` the link lets that person into their account, otherwise it creates a new one. */
export async function createInvite(
  env: Env,
  name: string,
  userId: string | null,
  // Links into an existing account are handed over right away, so they live for a day rather than a week.
  lifetime = (userId ? 1 : INVITE_DAYS) * DAY,
  byAdmin = false,
): Promise<string> {
  const token = randomToken();
  await env.DB.prepare("INSERT INTO invites (token_hash, user_id, name, expires_at, by_admin) VALUES (?, ?, ?, ?, ?)")
    .bind(await hashToken(token), userId, name, Date.now() + lifetime, byAdmin ? 1 : 0)
    .run();
  return token;
}

/** Takes the signed-in person along to another address of this library, where they need a passkey of its own. */
export async function moveTo(c: Ctx, to: string): Promise<string> {
  const { id, name } = c.var.user;
  const address = otherAddress(c.env, relyingParty(c).origin, to);
  return `${address}/join/${await createInvite(c.env, name, id, MOVE_MINUTES * 60_000)}`;
}

interface Invite {
  token_hash: string;
  user_id: string | null;
  name: string;
  /** Someone can already sign in to the account, so this link only adds another way. */
  enrolled: number;
  username: string | null;
  /** The admin made it, for someone else's account. */
  by_admin: number;
}

export async function findInvite(env: Env, token: string): Promise<Invite> {
  const invite = await env.DB.prepare(
    `SELECT i.token_hash, i.user_id, coalesce(u.name, i.name) AS name, i.by_admin, w.username,
       w.user_id IS NOT NULL OR EXISTS (SELECT 1 FROM passkeys p WHERE p.user_id = i.user_id) AS enrolled
     FROM invites i LEFT JOIN users u ON u.id = i.user_id LEFT JOIN passwords w ON w.user_id = i.user_id
     WHERE i.token_hash = ? AND i.expires_at > ? AND (i.user_id IS NULL OR u.status = 'active')`,
  )
    .bind(await hashToken(token), Date.now())
    .first<Invite>();
  return invite ?? usedLink();
}

const usedLink = (): never => fail(404, "This link has expired or was already used. Ask for a new one.");

/** Otherwise a link someone was sent could quietly swap their library for the sender's. */
export async function joinable(c: Ctx, invite: Invite): Promise<void> {
  const here = await getSession(c);
  if (invite.user_id && here && here.id !== invite.user_id) {
    fail(409, `You’re signed in as ${here.name} here, and this link is for another account. Sign out first if it’s yours.`);
  }
}

/**
 * Lets someone in with their first passkey or password on this device. One transaction, and every step depends on
 * `live`, what gives them the right to: two people racing for one link, or for a new installation, can't both win.
 */
export async function redeem(
  c: Ctx,
  by: {
    userId: string;
    name: string;
    live: { sql: string; values: unknown[] };
    /** What has to happen before `credential`, which has to depend on `live` too. */
    first: D1PreparedStatement[];
    credential: D1PreparedStatement;
    passkeyId: string | null;
    /** The hash of the link's token, if there is one. */
    token: string | null;
    refuse?: () => never;
  },
): Promise<void> {
  const { env } = c;
  const { userId, name, live } = by;
  const created = by.token
    ? [env.DB.prepare(`INSERT OR IGNORE INTO users (id, name, created_at) SELECT ?, ?, ? ${live.sql} AND user_id IS NULL`).bind(userId, name, Date.now(), ...live.values)]
    : [];
  // A replaced password takes the other links into the account along.
  const used = by.token
    ? [env.DB.prepare(`DELETE FROM invites WHERE token_hash = ?1${by.passkeyId === null ? " OR user_id = (SELECT user_id FROM invites WHERE token_hash = ?1)" : ""}`).bind(by.token)]
    : [];
  const before = [
    ...created,
    env.DB.prepare(
      `UPDATE users SET name = ? WHERE id = ? AND NOT EXISTS (SELECT 1 FROM passkeys WHERE user_id = users.id)
       AND NOT EXISTS (SELECT 1 FROM passwords WHERE user_id = users.id) AND EXISTS (SELECT 1 ${live.sql})`,
    ).bind(name, userId, ...live.values),
    ...by.first,
  ];
  const results = await env.DB.batch([...before, by.credential, ...used]);
  if (results[before.length]!.meta.changes === 0) return (by.refuse ?? usedLink)();
  await startSession(c, userId, by.passkeyId);
}

// ---- Registering a passkey ----

/** Stands in for a link's hash while the first person makes the admin's account. */
const FIRST = "first";

/** A link, being the first person here, or being signed in decides which account the passkey belongs to. */
export async function registrationOptions(c: Ctx, by: { token: string; name: string } | { first: true; name: string } | { user: User }) {
  let userId: string;
  let name: string;
  let inviteHash: string | null = null;
  if ("user" in by) {
    userId = by.user.id;
    name = by.user.name;
  } else if ("first" in by) {
    if ((await setupState(c.env)) !== "open") return notClaimable();
    userId = "owner";
    name = by.name;
    inviteHash = FIRST;
  } else {
    const invite = await findInvite(c.env, by.token);
    await joinable(c, invite);
    userId = invite.user_id ?? crypto.randomUUID();
    name = invite.enrolled ? invite.name : by.name;
    inviteHash = invite.token_hash;
  }
  const { results } = await c.env.DB.prepare("SELECT id, transports FROM passkeys WHERE user_id = ?")
    .bind(userId)
    .all<{ id: string; transports: string }>();
  const options = await generateRegistrationOptions({
    rpName: "Photoflare",
    rpID: relyingParty(c).id,
    userName: name,
    userID: new TextEncoder().encode(userId) as Uint8Array<ArrayBuffer>,
    attestationType: "none",
    excludeCredentials: results.map((p) => ({ id: p.id, transports: JSON.parse(p.transports) as string[] })),
    // Discoverable, so signing in needs no username; verified, because the passkey is the only factor.
    authenticatorSelection: { residentKey: "required", userVerification: "required" },
  });
  await saveChallenge(c, { challenge: options.challenge, user_id: userId, invite_hash: inviteHash, name });
  return options;
}

export async function finishRegistration(
  c: Ctx,
  response: RegistrationResponseJSON,
  label: string,
  signedIn: User | null,
): Promise<void> {
  const expected = await takeChallenge(c);
  const userId = expected.user_id;
  if (!userId || (!expected.invite_hash && signedIn?.id !== userId)) return fail(400, "Please start again.");

  const rp = relyingParty(c);
  const result = await verifyRegistrationResponse({
    response,
    expectedChallenge: expected.challenge,
    expectedOrigin: rp.origin,
    expectedRPID: rp.id,
    requireUserVerification: true,
  }).catch((err: Error) => {
    console.warn(JSON.stringify({ message: "passkey registration rejected", reason: err.message }));
    return null;
  });
  if (!result?.verified) return fail(400, "That passkey couldn’t be verified. Please try again.");

  const { credential } = result.registrationInfo;
  const now = Date.now();
  const place = addresses(c.env).length > 1 ? `${label} at ${new URL(rp.origin).host}` : label;
  const passkey = [credential.id, userId, credential.publicKey, credential.counter, JSON.stringify(credential.transports ?? []), place, now];
  // Its owner should be able to tell when it was the admin's link that let a passkey in.
  const insert = (label = "?") =>
    `INSERT INTO passkeys (id, user_id, public_key, counter, transports, label, created_at) SELECT ?, ?, ?, ?, ?, ${label}, ?`;

  if (!expected.invite_hash) {
    await c.env.DB.prepare(insert()).bind(...passkey).run();
    return;
  }
  const first = expected.invite_hash === FIRST;
  const live = first
    ? { sql: CLAIMABLE, values: [now] }
    : { sql: "FROM invites WHERE token_hash = ? AND expires_at > ?", values: [expected.invite_hash, now] };
  await redeem(c, {
    userId, name: expected.name ?? "", live, first: [], passkeyId: credential.id,
    credential: c.env.DB.prepare(`${insert(first ? "?" : "? || CASE WHEN by_admin = 1 AND user_id IS NOT NULL THEN ' (link from the admin)' ELSE '' END")} ${live.sql}`).bind(...passkey, ...live.values),
    token: first ? null : expected.invite_hash,
    refuse: first ? notClaimable : undefined,
  });
}
