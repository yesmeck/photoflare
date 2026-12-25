/** Accounts: a person's own passkeys, and the admin's view of who has access. */
import type { Passkey, PendingInvite, Person } from "../shared";
import type { Session } from "./auth";

export async function listPasskeys(env: Env, user: Session): Promise<Passkey[]> {
  const { results } = await env.DB.prepare(
    `SELECT id, label, created_at AS createdAt, last_used_at AS lastUsedAt FROM passkeys WHERE user_id = ? ORDER BY created_at`,
  )
    .bind(user.id)
    .all<Omit<Passkey, "current">>();
  return results.map((p) => ({ ...p, current: p.id === user.passkeyId }));
}

/** Also signs out every session started with it. The last way to sign in stays, or the account would be locked out. */
export async function removePasskey(env: Env, userId: string, id: string): Promise<boolean> {
  const { meta } = await env.DB.prepare(
    `DELETE FROM passkeys WHERE id = ?1 AND user_id = ?2 AND 
       (SELECT count(*) FROM passkeys WHERE user_id = ?2) + (SELECT count(*) FROM passwords WHERE user_id = ?2) > 1`,
  )
    .bind(id, userId)
    .run();
  return meta.changes > 0;
}

export async function rename(env: Env, userId: string, name: string): Promise<void> {
  await env.DB.prepare("UPDATE users SET name = ? WHERE id = ?").bind(name, userId).run();
}

export async function listPeople(env: Env): Promise<{ people: Person[]; invites: PendingInvite[] }> {
  const [people, invites] = await env.DB.batch([
    env.DB.prepare(
      `SELECT u.id, u.name, u.is_admin, u.status,
         (SELECT count(*) FROM photos p WHERE p.user_id = u.id AND p.status = 'ready') AS photos,
         (SELECT coalesce(sum(size), 0) FROM photos p WHERE p.user_id = u.id AND p.status = 'ready') AS bytes,
         (SELECT count(*) FROM passkeys k WHERE k.user_id = u.id) AS passkeys
       FROM users u WHERE u.status <> 'deleted' ORDER BY u.is_admin DESC, u.created_at`,
    ),
    env.DB.prepare(
      `SELECT token_hash AS id, name, expires_at AS expiresAt FROM invites
       WHERE user_id IS NULL AND expires_at > ? ORDER BY expires_at`,
    ).bind(Date.now()),
  ]);
  return {
    people: (people!.results as (Omit<Person, "isAdmin"> & { is_admin: number })[]).map(({ is_admin, ...p }) => ({
      ...p,
      isAdmin: is_admin === 1,
    })),
    invites: invites!.results as PendingInvite[],
  };
}

export async function findPerson(env: Env, id: string): Promise<{ id: string; name: string } | null> {
  return env.DB.prepare("SELECT id, name FROM users WHERE id = ? AND status = 'active'").bind(id).first();
}

export async function cancelInvite(env: Env, id: string): Promise<void> {
  await env.DB.prepare("DELETE FROM invites WHERE token_hash = ?").bind(id).run();
}

/** Blocking signs the person out and pauses their share links. Nothing is deleted. */
export async function setBlocked(env: Env, id: string, blocked: boolean): Promise<boolean> {
  const [updated] = await env.DB.batch([
    env.DB.prepare("UPDATE users SET status = ? WHERE id = ? AND is_admin = 0 AND status <> 'deleted'").bind(
      blocked ? "blocked" : "active",
      id,
    ),
    env.DB.prepare("DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE id = ? AND status = 'blocked')").bind(id),
    env.DB.prepare("DELETE FROM password_sessions WHERE user_id IN (SELECT id FROM users WHERE id = ? AND status = 'blocked')").bind(id),
    env.DB.prepare("DELETE FROM devices WHERE user_id IN (SELECT id FROM users WHERE id = ? AND status = 'blocked')").bind(id),
  ]);
  return updated!.meta.changes > 0;
}

/** Only a blocked account can be deleted. Its files are then erased by `purge`, which can take several runs. */
export async function deletePerson(env: Env, id: string): Promise<boolean> {
  const [updated] = await env.DB.batch([
    env.DB.prepare("UPDATE users SET status = 'deleted' WHERE id = ? AND is_admin = 0 AND status = 'blocked'").bind(id),
    env.DB.prepare("DELETE FROM passkeys WHERE user_id IN (SELECT id FROM users WHERE id = ? AND status = 'deleted')").bind(id),
    env.DB.prepare("DELETE FROM passwords WHERE user_id IN (SELECT id FROM users WHERE id = ? AND status = 'deleted')").bind(id),
  ]);
  return updated!.meta.changes > 0;
}
