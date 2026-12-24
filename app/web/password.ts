/** Runs in a worker of its own, because making a key keeps a phone busy for a second or so. Only loaded for passwords. */
import { argon2id } from "hash-wasm";
import type { KeyRecipe } from "../../src/shared";
import { normalize, problemWith } from "./password-rules";

export type Ask = { password: string } & ({ recipe: KeyRecipe } | { newFor: string });

async function makeKey(password: string, { kdf, salt }: KeyRecipe): Promise<string> {
  const [, m, t, p] = kdf.match(/^argon2id\$m=(\d+),t=(\d+),p=(\d+)$/) ?? [];
  if (!m) throw new Error("Photoflare was updated. Reload the page and try again.");
  return argon2id({
    password: normalize(password), salt: new TextEncoder().encode(salt),
    memorySize: Number(m), iterations: Number(t), parallelism: Number(p), hashLength: 32, outputType: "hex",
  });
}

addEventListener("message", ({ data }: MessageEvent<Ask>) => {
  const answer = "recipe" in data ? makeKey(data.password, data.recipe) : problemWith(data.password, data.newFor);
  const reply = (message: { value?: string | null; error?: string }) => (postMessage as (message: unknown) => void)(message);
  answer.then((value) => reply({ value }), (err: Error) => reply({ error: err.message }));
});
