import { startAuthentication, startRegistration } from "@simplewebauthn/browser";
import { send } from "./http";

/** Browsers report cancelling, timing out and having no usable passkey all as NotAllowedError. */
function explain(err: unknown): never {
  const name = (err as Error).name;
  if (name === "NotAllowedError" || name === "AbortError") throw new Error("Nothing was selected. Try again when you’re ready.");
  if (name === "InvalidStateError") throw new Error("This device already has a passkey for this account. Use it to sign in.");
  throw err;
}

type Options<T extends (arg: never) => unknown> = Parameters<T>[0] extends { optionsJSON: infer O } ? O : never;

async function authenticate(path: string): Promise<void> {
  const optionsJSON = await send<Options<typeof startAuthentication>>("POST", `${path}/options`);
  const response = await startAuthentication({ optionsJSON }).catch(explain);
  await send("POST", `${path}/verify`, { response });
}

export const signIn = () => authenticate("/api/auth/login");
/** Shows once more that it is still the same person. */
export const confirmPasskey = () => authenticate("/api/account/confirm");

/** With an invite, or as the first person here, this joins or adds a device; without one it adds a passkey to the signed-in account. */
export async function addPasskey(invite?: { token: string; name: string } | { first: true; name: string }): Promise<void> {
  const optionsJSON = await send<Options<typeof startRegistration>>("POST", "/api/auth/register/options", invite ?? {});
  const response = await startRegistration({ optionsJSON }).catch(explain);
  await send("POST", "/api/auth/register/verify", { response, label: deviceLabel() });
}

function deviceLabel(): string {
  const ua = navigator.userAgent;
  const pick = (options: [RegExp, string][]) => options.find(([test]) => test.test(ua))?.[1];
  const browser = pick([[/Edg/, "Edge"], [/Firefox|FxiOS/, "Firefox"], [/Chrome|CriOS/, "Chrome"], [/Safari/, "Safari"]]);
  const system = pick([[/iPhone/, "iPhone"], [/iPad/, "iPad"], [/Android/, "Android"], [/Mac/, "Mac"], [/Windows/, "Windows"], [/Linux/, "Linux"]]);
  return [browser ?? "Browser", system && `on ${system}`].filter(Boolean).join(" ");
}
