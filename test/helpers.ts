import { applyD1Migrations, createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import { isoCBOR } from "@simplewebauthn/server/helpers";
import { expect } from "vitest";
import type { KeyRecipe, Page, Photo } from "../src/shared";
import worker from "../src/worker/index";
import { hashToken } from "../src/worker/auth";

export const ORIGIN = "https://photos.test";
type Bytes = Uint8Array<ArrayBuffer>;
export const bytes = (text: string) => new TextEncoder().encode(text) as Bytes;
const sha256 = async (data: Bytes) => new Uint8Array(await crypto.subtle.digest("SHA-256", data));
const hex = (data: Uint8Array) => [...data].map((b) => b.toString(16).padStart(2, "0")).join("");
const base64url = (data: Uint8Array) =>
  btoa(String.fromCharCode(...data)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
const concat = (...parts: Uint8Array[]) => new Uint8Array(parts.flatMap((p) => [...p])) as Bytes;

/** One browser at one address: keeps its own cookies. */
export class Client {
  cookies = new Map<string, string>();
  origin = ORIGIN;
  /** Settings of the Worker that differ from wrangler.base.jsonc. */
  vars: Record<string, string> | null = null;
  static at(origin: string, vars: Record<string, string> | null) {
    return Object.assign(new Client(), { origin, vars });
  }
  constructor(readonly ip = `10.0.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`) {}

  async call(path: string, init: RequestInit = {}): Promise<Response> {
    const headers = new Headers(init.headers);
    headers.set("cookie", [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; "));
    headers.set("cf-connecting-ip", this.ip);
    const request = new Request(this.origin + path, { ...init, headers });
    const context = createExecutionContext();
    const res = this.vars ? await worker.fetch(request as never, { ...env, ...this.vars }, context) : await exports.default.fetch(request);
    if (this.vars) await waitOnExecutionContext(context);
    for (const cookie of res.headers.getSetCookie()) {
      const [pair = ""] = cookie.split(";");
      const at = pair.indexOf("=");
      if (/max-age=0/i.test(cookie)) this.cookies.delete(pair.slice(0, at));
      else this.cookies.set(pair.slice(0, at), pair.slice(at + 1));
    }
    return res;
  }
  send(path: string, body: unknown = {}, method = "POST", headers: Record<string, string> = {}) {
    return this.call(path, { method, body: JSON.stringify(body), headers: { "content-type": "application/json", ...headers } });
  }
  async json<T>(path: string): Promise<T> {
    const res = await this.call(path);
    expect(res.status, path).toBe(200);
    return res.json();
  }

  async reserve(content: string, extra: Record<string, unknown> = {}) {
    const data = bytes(content);
    const res = await this.send("/api/photos", {
      hash: hex(await sha256(data)), filename: `${content}.jpg`, mime: "image/jpeg", size: data.length,
      width: 40, height: 30, takenAt: "2024-05-01T10:00:00", lat: 59.3, lon: 18.1, camera: "Fuji X100", ...extra,
    });
    return { res, data };
  }
  put(id: string, variant: string, data: Bytes, type = "image/webp") {
    return this.call(`/api/uploads/${id}/${variant}`, {
      method: "PUT", body: data, headers: { "content-type": type, "content-length": String(data.length) },
    });
  }
  async upload(content: string, extra: Record<string, unknown> = {}): Promise<Photo> {
    const { res, data } = await this.reserve(content, extra);
    const { id } = (await res.json()) as { id: string };
    expect((await this.put(id, "original", data)).status).toBe(200);
    await this.put(id, "preview", bytes(`preview ${content}`));
    await this.put(id, "thumb", bytes(`thumb ${content}`));
    const commit = await this.call(`/api/uploads/${id}/commit`, { method: "POST" });
    expect(commit.status).toBe(200);
    return commit.json();
  }
  list = (query = "") => this.json<Page<Photo>>(`/api/photos?${query}`);
  names = async (query = "") => (await this.list(query)).photos.map((p) => p.filename.replace(".jpg", ""));
}

export async function reset() {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  await env.DB.batch(
    ["album_invites", "album_members", "album_photos", "photo_tags", "albums", "photos", "sessions", "passkeys", "password_sessions", "passwords", "password_attempts", "invites", "challenges", "devices", "device_codes"]
      .map((t) => env.DB.prepare(`DELETE FROM ${t}`))
      .concat(env.DB.prepare("DELETE FROM users WHERE id <> 'owner'"), env.DB.prepare("UPDATE users SET name = 'Owner', status = 'active'"),
        env.DB.prepare("UPDATE installation SET claimed_at = NULL, open_until = (unixepoch() + 3600) * 1000")),
  );
}

/** A signed-in client, skipping the passkey ceremony (which passkeys.test.ts covers). */
export async function signedIn(userId: string): Promise<Client> {
  const client = new Client();
  const token = crypto.randomUUID();
  await env.DB.batch([
    env.DB.prepare("INSERT OR IGNORE INTO users (id, name, created_at) VALUES (?1, ?1, 1)").bind(userId),
    env.DB.prepare(
      "INSERT INTO passkeys (id, user_id, public_key, counter, transports, label, created_at) VALUES (?, ?, x'00', 0, '[]', 'test', 1)",
    ).bind(token, userId),
    env.DB.prepare("INSERT INTO sessions VALUES (?, ?, ?, ?)").bind(await hashToken(token), userId, token, Date.now() + 1e10),
  ]);
  client.cookies.set("photos_session", token);
  return client;
}

/** What a browser sends for a password. Not Argon2id, which can't run in here and which the server doesn't notice. */
export async function keyFor(client: Client, username: string, password: string) {
  const res = await client.send("/api/auth/password/options", { username });
  expect(res.status).toBe(200);
  const { kdf, salt } = (await res.json()) as KeyRecipe;
  return { username, kdf, key: hex(await sha256(bytes(`${kdf} ${salt} ${password}`))) };
}
export const passwordLogin = async (client: Client, username: string, password: string) =>
  client.send("/api/auth/password/verify", await keyFor(client, username, password));

/** A software authenticator holding one ES256 passkey. */
export class Authenticator {
  id = base64url(crypto.getRandomValues(new Uint8Array(16)));
  counter = 0;
  userVerified = true;
  private constructor(readonly keys: CryptoKeyPair) {}
  static async create() {
    return new Authenticator(
      (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as CryptoKeyPair,
    );
  }

  /** The hostname it was made for, which goes into everything it signs. */
  rpId = "photos.test";
  private async authData(attested: Uint8Array = new Uint8Array()) {
    const flags = 0x01 | (this.userVerified ? 0x04 : 0) | (attested.length ? 0x40 : 0);
    const counter = new Uint8Array(4);
    new DataView(counter.buffer).setUint32(0, ++this.counter);
    return concat(await sha256(bytes(this.rpId)), new Uint8Array([flags]), counter, attested);
  }
  private clientData = (type: string, challenge: string, origin: string) => bytes(JSON.stringify({ type, challenge, origin }));
  private wrap = (response: object) => ({
    id: this.id, rawId: this.id, type: "public-key", clientExtensionResults: {}, response,
  });
  private rawId = () => Uint8Array.from(atob(this.id.replaceAll("-", "+").replaceAll("_", "/")), (c) => c.charCodeAt(0));

  async attest(challenge: string, origin = ORIGIN) {
    const raw = new Uint8Array((await crypto.subtle.exportKey("raw", this.keys.publicKey)) as ArrayBuffer);
    const cose = isoCBOR.encode(new Map<number, number | Uint8Array>([[1, 2], [3, -7], [-1, 1], [-2, raw.slice(1, 33)], [-3, raw.slice(33)]]) as never);
    const id = this.rawId();
    const authData = await this.authData(concat(new Uint8Array(16), new Uint8Array([0, id.length]), id, cose));
    const attestation = isoCBOR.encode(
      new Map<string, unknown>([["fmt", "none"], ["attStmt", new Map()], ["authData", authData]]) as never,
    );
    return this.wrap({
      clientDataJSON: base64url(this.clientData("webauthn.create", challenge, origin)),
      attestationObject: base64url(attestation),
      transports: ["internal"],
    });
  }

  async assert(challenge: string, origin = ORIGIN) {
    const authData = await this.authData();
    const clientData = this.clientData("webauthn.get", challenge, origin);
    const raw = new Uint8Array(
      await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, this.keys.privateKey, concat(authData, await sha256(clientData))),
    );
    // WebAuthn signatures are DER; WebCrypto produces the two raw integers.
    const integer = (n: Uint8Array) => {
      let i = 0;
      while (i < 31 && n[i] === 0) i++;
      const body = n[i]! & 0x80 ? concat(new Uint8Array([0]), n.slice(i)) : n.slice(i);
      return concat(new Uint8Array([2, body.length]), body);
    };
    const body = concat(integer(raw.slice(0, 32)), integer(raw.slice(32)));
    return this.wrap({
      clientDataJSON: base64url(clientData),
      authenticatorData: base64url(authData),
      signature: base64url(concat(new Uint8Array([0x30, body.length]), body)),
    });
  }

  async register(client: Client, by: { token: string; name: string } | { first: true; name: string } | Record<string, never>) {
    const res = await client.send("/api/auth/register/options", by);
    if (!res.ok) return res;
    const { challenge } = (await res.json()) as { challenge: string };
    return client.send("/api/auth/register/verify", { response: await this.attest(challenge, client.origin), label: "Test device" });
  }
  async login(client: Client, origin = client.origin, path = "/api/auth/login") {
    const { challenge } = (await (await client.send(`${path}/options`)).json()) as { challenge: string };
    return client.send(`${path}/verify`, { response: await this.assert(challenge, origin) });
  }
}
