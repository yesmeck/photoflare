/** Passkeys, sessions, and the one-time links that let someone register a passkey. */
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

const SESSION = "photos_session";
const CHALLENGE = "photos_challenge";
const DAY = 24 * 60 * 60 * 1000;
const SESSION_DAYS = 90;
const CHALLENGE_MINUTES = 5;

export interface Session extends User {
  /** What this session signed in with: a passkey in a browser, or a connected app. */
  passkeyId: string | null;
  deviceId: string | null;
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

const cookieOptions = (c: Ctx) =>
  ({ path: "/", httpOnly: true, sameSite: "Strict", secure: new URL(c.req.url).protocol === "https:" }) as const;

/** The site as the browser sees it. The cross-site check has already tied `Origin` to this host. */
function relyingParty(c: Ctx): { origin: string; id: string } {
  const origin = c.req.header("origin") ?? new URL(c.req.url).origin;
  requireKnown(c.env, origin);
  return { origin, id: new URL(origin).hostname };
}

// ---- Sessions ----

export async function getSession(c: Ctx): Promise<Session | null> {
  const token = getCookie(c, SESSION);
  if (!token) return null;
  const row = await c.env.DB.prepare(
    `SELECT u.id, u.name, u.is_admin, s.passkey_id FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = ? AND s.expires_at > ? AND u.status = 'active'`,
  )
    .bind(await hashToken(token), Date.now())
    .first<{ id: string; name: string; is_admin: number; passkey_id: string }>();
  return row && { id: row.id, name: row.name, isAdmin: row.is_admin === 1, passkeyId: row.passkey_id, deviceId: null };
}

async function startSession(c: Ctx, userId: string, passkeyId: string): Promise<void> {
  const token = randomToken();
  await c.env.DB.prepare("INSERT INTO sessions (token_hash, user_id, passkey_id, expires_at) VALUES (?, ?, ?, ?)")
    .bind(await hashToken(token), userId, passkeyId, Date.now() + SESSION_DAYS * DAY)
    .run();
  setCookie(c, SESSION, token, { ...cookieOptions(c), maxAge: (SESSION_DAYS * DAY) / 1000 });
}

export async function endSession(c: Ctx): Promise<void> {
  const token = getCookie(c, SESSION);
  if (token) {
    await c.env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(await hashToken(token)).run();
  }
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

export async function loginOptions(c: Ctx) {
  const options = await generateAuthenticationOptions({ rpID: relyingParty(c).id, userVerification: "required" });
  await saveChallenge(c, { challenge: options.challenge, user_id: null, invite_hash: null, name: null });
  return options;
}

export async function finishLogin(c: Ctx, response: AuthenticationResponseJSON): Promise<void> {
  const refuse = () => fail(401, "That passkey isn’t registered here, or access was removed.");
  const expected = await takeChallenge(c);
  if (expected.user_id !== null) return refuse();
  const passkey = await c.env.DB.prepare(
    `SELECT p.* FROM passkeys p JOIN users u ON u.id = p.user_id WHERE p.id = ? AND u.status = 'active'`,
  )
    .bind(String(response.id))
    .first<{ id: string; user_id: string; public_key: ArrayBuffer | number[]; counter: number; transports: string }>();
  if (!passkey) return refuse();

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

/** With a `userId` the link adds a passkey to that account, otherwise it creates a new one. */
export async function createInvite(
  env: Env,
  name: string,
  userId: string | null,
  // Links into an existing account are handed over right away, so they live for a day rather than a week.
  lifetime = (userId ? 1 : INVITE_DAYS) * DAY,
): Promise<string> {
  const token = randomToken();
  await env.DB.prepare("INSERT INTO invites (token_hash, user_id, name, expires_at) VALUES (?, ?, ?, ?)")
    .bind(await hashToken(token), userId, name, Date.now() + lifetime)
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
  /** The account already has a passkey, so this link only adds a device. */
  enrolled: number;
}

export async function findInvite(env: Env, token: string): Promise<Invite> {
  const invite = await env.DB.prepare(
    `SELECT i.token_hash, i.user_id, coalesce(u.name, i.name) AS name,
       EXISTS (SELECT 1 FROM passkeys p WHERE p.user_id = i.user_id) AS enrolled
     FROM invites i LEFT JOIN users u ON u.id = i.user_id
     WHERE i.token_hash = ? AND i.expires_at > ? AND (i.user_id IS NULL OR u.status = 'active')`,
  )
    .bind(await hashToken(token), Date.now())
    .first<Invite>();
  return invite ?? fail(404, "This link has expired or was already used. Ask for a new one.");
}

// ---- Registering a passkey ----

/** Either an invite link or the signed-in user decides which account the passkey belongs to. */
export async function registrationOptions(c: Ctx, by: { token: string; name: string } | { user: User }) {
  let userId: string;
  let name: string;
  let inviteHash: string | null = null;
  if ("user" in by) {
    userId = by.user.id;
    name = by.user.name;
  } else {
    const invite = await findInvite(c.env, by.token);
    // Otherwise a link someone was sent could quietly swap their library for the sender's.
    const here = await getSession(c);
    if (invite.user_id && here && here.id !== invite.user_id) {
      return fail(409, `You’re signed in as ${here.name} here, and this link is for another account. Sign out first if it’s yours.`);
    }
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
  const insert = "INSERT INTO passkeys (id, user_id, public_key, counter, transports, label, created_at) SELECT ?, ?, ?, ?, ?, ?, ?";

  if (!expected.invite_hash) {
    await c.env.DB.prepare(insert).bind(...passkey).run();
    return;
  }
  // One transaction, and every step depends on the invite still existing: two people racing for one link can't both win.
  const live = "FROM invites WHERE token_hash = ? AND expires_at > ?";
  const [, , added] = await c.env.DB.batch([
    c.env.DB.prepare(`INSERT OR IGNORE INTO users (id, name, created_at) SELECT ?, ?, ? ${live} AND user_id IS NULL`)
      .bind(userId, expected.name, now, expected.invite_hash, now),
    c.env.DB.prepare(
      `UPDATE users SET name = ? WHERE id = ? AND NOT EXISTS (SELECT 1 FROM passkeys WHERE user_id = users.id)
       AND EXISTS (SELECT 1 ${live})`,
    ).bind(expected.name, userId, expected.invite_hash, now),
    c.env.DB.prepare(`${insert} ${live}`).bind(...passkey, expected.invite_hash, now),
    c.env.DB.prepare("DELETE FROM invites WHERE token_hash = ?").bind(expected.invite_hash),
  ]);
  if (added!.meta.changes === 0) return fail(404, "This link has expired or was already used. Ask for a new one.");
  await startSession(c, userId, credential.id);
}
