/** The first account of a new installation: whoever opens the site first can make it, but only briefly and only once. */
import { HTTPException } from "hono/http-exception";
import type { SetupState } from "../shared";

/**
 * Nobody has ever been able to sign in, and nothing is stored. Part of the statements that make the account, so of two
 * people at once only one gets it. `claimed_at` alone would do; the rest is there in case it is ever wrong.
 */
const UNCLAIMED = `FROM installation WHERE claimed_at IS NULL
  AND NOT EXISTS (SELECT 1 FROM passkeys) AND NOT EXISTS (SELECT 1 FROM passwords)
  AND NOT EXISTS (SELECT 1 FROM photos) AND NOT EXISTS (SELECT 1 FROM albums)`;
export const CLAIMABLE = `${UNCLAIMED} AND open_until > ?`;

/** Null once the library has an owner, which is for good. */
export async function setupState(env: Env): Promise<SetupState | null> {
  const row = await env.DB.prepare(`SELECT open_until ${UNCLAIMED}`).first<{ open_until: number }>();
  return row && (row.open_until > Date.now() ? "open" : "closed");
}

export const notClaimable = (): never => {
  throw new HTTPException(403, { message: "This library already has an owner, or the time to set it up is over. Reload the page." });
};
