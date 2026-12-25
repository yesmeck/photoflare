/** What a new password has to be, checked where it is typed: the server never sees it. */
import { MAX_PASSWORD, MIN_PASSWORD } from "../../src/shared";
import common from "./common-passwords.txt?raw";

/** The same letter can be typed in more than one way, so that it may look different to a computer on another device. */
export const normalize = (password: string) => password.normalize("NFC");

/** See scripts/common-passwords.mjs. */
const SIZE = 5;
let known: Set<string> | undefined;
function commonOnes(): Set<string> {
  if (known) return known;
  const bytes = atob(common.trim());
  known = new Set(Array.from({ length: bytes.length / SIZE }, (_, i) => bytes.slice(i * SIZE, (i + 1) * SIZE)));
  return known;
}

async function isCommon(password: string): Promise<boolean> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(password)));
  return commonOnes().has(String.fromCharCode(...digest.subarray(0, SIZE)));
}

/** A short piece over and over, or characters that follow each other, like "abcabcabc" and "123456789". */
function isPattern(password: string): boolean {
  for (let size = 1; size <= 8; size++) {
    if (password === password.slice(0, size).repeat(Math.ceil(password.length / size)).slice(0, password.length)) return true;
  }
  const steps = Array.from({ length: password.length - 1 }, (_, i) => password.charCodeAt(i + 1) - password.charCodeAt(i));
  // Counting on from 9 to 0 is a step as well.
  return steps.every((step) => step === 1 || step === -9) || steps.every((step) => step === -1 || step === 9);
}

/** Why someone can't have this password, in words for them; null when it is fine. Deliberately no rules about kinds of characters. */
export async function problemWith(typed: string, username: string): Promise<string | null> {
  const password = normalize(typed);
  const length = [...password].length;
  if (length < MIN_PASSWORD) return `Use at least ${MIN_PASSWORD} characters. A few words that don’t belong together are easy to remember.`;
  if (length > MAX_PASSWORD) return `Use at most ${MAX_PASSWORD} characters.`;
  const lower = password.toLowerCase();
  if (isPattern(lower)) return "That is a simple pattern, which is one of the first things people try. Choose something else.";
  if (await isCommon(lower)) return "Many people use that password, so it is one of the first that others try. Choose something else.";
  // What is left has to be worth something without the two things anyone would guess here.
  const rest = lower.replaceAll(username.toLowerCase(), "").replaceAll("photoflare", "");
  if ([...rest].length < 8 && rest !== lower) return "That is mostly your username or the name of this app. Choose something else.";
  return null;
}
