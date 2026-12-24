/**
 * Who may add to an album besides its owner. Callers check that the album is the user's own before inviting or
 * removing anyone; `library.ts` decides what a contributor sees and may change.
 */
import { HTTPException } from "hono/http-exception";
import { INVITE_DAYS, type AlbumInvite, type AlbumPeople } from "../shared";
import { hashToken, randomToken } from "./auth";

const DAY = 24 * 60 * 60 * 1000;

/** Pending invitations are the owner's business, so contributors don't get them. */
export async function list(env: Env, albumId: string, forOwner: boolean): Promise<AlbumPeople> {
  const [contributors, invites] = await env.DB.batch([
    env.DB.prepare(
      `SELECT u.id, u.name,
         (SELECT count(*) FROM album_photos ap JOIN photos p ON p.id = ap.photo_id
          WHERE ap.album_id = m.album_id AND p.user_id = u.id AND p.status = 'ready' AND p.deleted_at IS NULL) AS photos
       FROM album_members m JOIN users u ON u.id = m.user_id
       WHERE m.album_id = ? AND u.status <> 'deleted' ORDER BY m.added_at, u.name`,
    ).bind(albumId),
    env.DB.prepare(
      `SELECT token_hash AS id, name, expires_at AS expiresAt FROM album_invites
       WHERE album_id = ? AND expires_at > ? ORDER BY expires_at`,
    ).bind(albumId, Date.now()),
  ]);
  return {
    contributors: contributors!.results as AlbumPeople["contributors"],
    invites: forOwner ? (invites!.results as AlbumPeople["invites"]) : [],
  };
}

export async function invite(env: Env, albumId: string, name: string): Promise<string> {
  const token = randomToken();
  await env.DB.prepare("INSERT INTO album_invites (token_hash, album_id, name, expires_at) VALUES (?, ?, ?, ?)")
    .bind(await hashToken(token), albumId, name, Date.now() + INVITE_DAYS * DAY)
    .run();
  return token;
}

export async function cancelInvite(env: Env, albumId: string, id: string): Promise<void> {
  await env.DB.prepare("DELETE FROM album_invites WHERE token_hash = ? AND album_id = ?").bind(id, albumId).run();
}

/** What a link leads to. `joined` when this person can open the album already, so there is nothing to accept. */
export async function findInvite(env: Env, userId: string, token: string): Promise<AlbumInvite> {
  const found = await env.DB.prepare(
    `SELECT a.id, a.title, o.name AS owner, a.share_token IS NOT NULL AS viaLink,
       (a.user_id = ?1 OR EXISTS (SELECT 1 FROM album_members m WHERE m.album_id = a.id AND m.user_id = ?1)) AS joined
     FROM album_invites i JOIN albums a ON a.id = i.album_id JOIN users o ON o.id = a.user_id
     WHERE i.token_hash = ?2 AND i.expires_at > ?3 AND o.status = 'active'`,
  )
    .bind(userId, await hashToken(token), Date.now())
    .first<Omit<AlbumInvite, "viaLink" | "joined"> & { viaLink: number; joined: number }>();
  if (!found) {
    throw new HTTPException(404, { message: "This link has expired or was already used. Ask the album’s owner for a new one." });
  }
  return { ...found, viaLink: found.viaLink === 1, joined: found.joined === 1 };
}

/** Uses the link up. Someone who is already in keeps it unused, for the person it was meant for. */
export async function accept(env: Env, userId: string, token: string): Promise<{ id: string }> {
  const { id, joined } = await findInvite(env, userId, token);
  if (joined) return { id };
  // A batch is one transaction: of two people racing for a link, the second finds it gone.
  const hash = await hashToken(token);
  const [added] = await env.DB.batch([
    env.DB.prepare(
      `INSERT OR IGNORE INTO album_members (album_id, user_id, added_at)
       SELECT album_id, ?, ? FROM album_invites WHERE token_hash = ? AND expires_at > ?`,
    ).bind(userId, Date.now(), hash, Date.now()),
    env.DB.prepare("DELETE FROM album_invites WHERE token_hash = ?").bind(hash),
  ]);
  if (!added!.meta.changes) await findInvite(env, userId, token);
  return { id };
}

/** Their photos leave the album with them, and stay in their own library. */
export async function remove(env: Env, albumId: string, userId: string): Promise<boolean> {
  const [, removed] = await env.DB.batch([
    env.DB.prepare(
      `DELETE FROM album_photos WHERE album_id = ?1 AND photo_id IN (SELECT id FROM photos WHERE user_id = ?2)
       AND EXISTS (SELECT 1 FROM album_members WHERE album_id = ?1 AND user_id = ?2)`,
    ).bind(albumId, userId),
    env.DB.prepare("DELETE FROM album_members WHERE album_id = ? AND user_id = ?").bind(albumId, userId),
  ]);
  return removed!.meta.changes > 0;
}
