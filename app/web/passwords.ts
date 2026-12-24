/** Signing in with a password. It never leaves the browser: what goes out is a key made from it. */
import type { KeyRecipe, PasswordInfo } from "../../src/shared";
import { request, send } from "./http";
import type { Ask } from "./password";

/** A new worker each time, so that the password and the memory it took are gone afterwards. */
function ask(question: Ask): Promise<string | null> {
  return new Promise((resolve, reject) => {
    const worker = new Worker("/password.js", { type: "module" });
    const done = (finish: () => void) => { worker.terminate(); finish(); };
    worker.onmessage = ({ data }: MessageEvent<{ value?: string | null; error?: string }>) =>
      done(() => (data.error === undefined ? resolve(data.value ?? null) : reject(new Error(data.error))));
    worker.onerror = () => done(() => reject(new Error("Can’t check passwords in this browser. Reload the page and try again.")));
    worker.postMessage(question);
  });
}

type Recipes = KeyRecipe & { current: KeyRecipe };
const recipes = (username: string) => send<Recipes>("POST", "/api/auth/password/options", { username });
const keyFor = async (password: string, recipe: KeyRecipe) => (await ask({ password, recipe }))!;

export async function signInWithPassword({ username, password }: { username: string; password: string }): Promise<void> {
  const key = await keyFor(password, await recipes(username));
  await send("POST", "/api/auth/password/verify", { username, key });
}

/** The current password of whoever is signed in, as a key. */
async function currentKey(current: string | null): Promise<string | null> {
  const { username } = await request<PasswordInfo>("/api/account/password");
  return current && username ? keyFor(current, await recipes(username)) : null;
}

export interface NewPassword {
  username: string;
  password: string;
  /** For someone who joins with a link, or is the first person here. Otherwise it is for the account that is signed in. */
  join?: { token: string; name: string } | { first: true; name: string };
  current?: string | null;
}

export async function setPassword({ username, password, join, current }: NewPassword): Promise<void> {
  const problem = await ask({ password, newFor: username });
  if (problem) throw new Error(problem);
  const { current: recipe } = await recipes(username);
  const chosen = { username, kdf: recipe.kdf, key: await keyFor(password, recipe) };
  if (join) await send("POST", "/api/auth/password/join", { ...join, ...chosen });
  else await send("PUT", "/api/account/password", { ...chosen, currentKey: await currentKey(current ?? null) });
}

export const removePassword = async ({ current }: { current: string | null }): Promise<void> =>
  void (await send("DELETE", "/api/account/password", { currentKey: await currentKey(current) }));
