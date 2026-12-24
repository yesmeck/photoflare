/** The addresses this library opens at. A passkey only works at the one it was made at. */
import { HTTPException } from "hono/http-exception";

/** Optional, and set as a secret so it isn't in the repository; hence not in the generated `Env`. */
type Setting = { ADDRESSES?: string };

/** Origins from `ADDRESSES`, separated by commas or spaces. Empty when it isn't set, and then any address of the Worker will do. */
export function addresses({ ADDRESSES = "" }: Env & Setting): string[] {
  return [...new Set(ADDRESSES.split(/[\s,]+/).filter(Boolean).map((text) => {
    const url = URL.canParse(text) ? new URL(text) : null;
    const local = url?.hostname === "localhost" || url?.hostname.endsWith(".localhost");
    if (url && (url.protocol === "https:" || (url.protocol === "http:" && local)) && url.href === `${url.origin}/`) return url.origin;
    // Guessing what was meant could open the door too far, so nobody can sign in until it is put right.
    console.error(JSON.stringify({ message: "ADDRESSES must list addresses like https://photos.example.com", found: text }));
    throw new HTTPException(500, { message: "This site’s ADDRESSES setting isn’t valid. Whoever runs it has to correct it." });
  }))];
}

/** Refuses to make or accept passkeys anywhere else than at the configured addresses. */
export function requireKnown(env: Env, origin: string): void {
  const known = addresses(env);
  if (known.length && !known.includes(origin)) {
    throw new HTTPException(403, { message: `You can’t sign in at this address. Go to ${known.join(" or ")}` });
  }
}

/** Only ever another configured address, because a link into the account is about to be sent there. */
export function otherAddress(env: Env, from: string, to: string): string {
  if (to === from || !addresses(env).includes(to)) {
    throw new HTTPException(400, { message: "This library isn’t set up to open at that address." });
  }
  return to;
}
