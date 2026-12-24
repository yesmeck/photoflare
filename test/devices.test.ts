import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import type { Device } from "../src/shared";
import { hashToken } from "../src/worker/auth";
import { bytes, Client, reset, signedIn } from "./helpers";

beforeEach(reset);

const VERIFIER = "a secret only the app knows";

/** An app: no cookies, just its token. */
class App extends Client {
  mediaKey = "";
  token = "";
  override call(path: string, init: RequestInit = {}) {
    const headers = new Headers(init.headers);
    if (this.token) headers.set("authorization", `Bearer ${this.token}`);
    return super.call(path, { ...init, headers });
  }
}

const authorize = async (browser: Client, name = "Pixel") => {
  const res = await browser.send("/api/devices", { name, challenge: await hashToken(VERIFIER) });
  expect(res.status).toBe(201);
  return ((await res.json()) as { code: string }).code;
};

async function connected(browser: Client, name?: string): Promise<App> {
  const app = new App();
  const res = await app.send("/api/devices/connect", { code: await authorize(browser, name), verifier: VERIFIER });
  expect(res.status).toBe(200);
  Object.assign(app, await res.json());
  return app;
}

describe("connecting an app", () => {
  it("gives the app the same library as the browser", async () => {
    const browser = await signedIn("ana");
    const app = await connected(browser);
    expect(await app.json("/api/session")).toEqual({ user: { id: "ana", name: "ana", isAdmin: false } });
    await app.upload("from-phone");
    expect(await browser.names()).toEqual(["from-phone"]);
  });

  it("needs the app's secret, and burns the code on a wrong guess", async () => {
    const browser = await signedIn("ana");
    const code = await authorize(browser);
    const thief = new App();
    expect((await thief.send("/api/devices/connect", { code, verifier: "guess" })).status).toBe(400);
    expect((await thief.send("/api/devices/connect", { code, verifier: VERIFIER })).status).toBe(400);
  });

  it("accepts a code once, and only for a few minutes", async () => {
    const browser = await signedIn("ana");
    const code = await authorize(browser);
    expect((await new App().send("/api/devices/connect", { code, verifier: VERIFIER })).status).toBe(200);
    expect((await new App().send("/api/devices/connect", { code, verifier: VERIFIER })).status).toBe(400);
    const late = await authorize(browser);
    await env.DB.prepare("UPDATE device_codes SET expires_at = 1").run();
    expect((await new App().send("/api/devices/connect", { code: late, verifier: VERIFIER })).status).toBe(400);
  });

  it("can't be started by someone who isn't signed in", async () => {
    expect((await new Client().send("/api/devices", { name: "x", challenge: "0".repeat(64) })).status).toBe(401);
  });
});

describe("what an app may do", () => {
  it("can't hand out access, even for the admin", async () => {
    const app = await connected(await signedIn("owner"));
    for (const [path, method] of [
      ["/api/account/link", "POST"], ["/api/account/passkeys", "GET"], ["/api/people", "GET"],
      ["/api/people/invites", "POST"], ["/api/devices", "GET"], ["/api/devices", "POST"],
    ] as const) {
      expect((await app.call(path, { method, body: method === "POST" ? "{}" : undefined })).status, path).toBe(403);
    }
    expect((await app.send("/api/auth/register/options", {})).status).toBe(401);
  });

  it("reads files with the media key, which opens nothing else", async () => {
    const browser = await signedIn("ana");
    const app = await connected(browser);
    const photo = await browser.upload("sea");
    const other = await (await signedIn("ben")).upload("private");
    const anyone = new Client();
    const file = await anyone.call(`/media/${photo.id}/original?key=${app.mediaKey}`);
    expect(file.status).toBe(200);
    expect(await file.text()).toBe("sea");
    expect((await anyone.call(`/media/${other.id}/original?key=${app.mediaKey}`)).status).toBe(404);
    expect((await anyone.call(`/media/${photo.id}/original?key=${app.token}`)).status).toBe(401);
    expect((await anyone.call(`/api/photos?key=${app.mediaKey}`)).status).toBe(401);
    expect((await anyone.call("/api/photos", { headers: { authorization: `Bearer ${app.mediaKey}` } })).status).toBe(401);
  });

  it("stops working when it is removed, signs out or its owner is blocked", async () => {
    const browser = await signedIn("ana");
    const [first, second, third] = [await connected(browser, "One"), await connected(browser, "Two"), await connected(browser, "Three")];
    const one = (await browser.json<Device[]>("/api/devices")).find((d) => d.name === "One")!;
    // Someone else's device is out of reach.
    await (await signedIn("ben")).call(`/api/devices/${one.id}`, { method: "DELETE" });
    expect((await first.call("/api/photos")).status).toBe(200);
    await browser.call(`/api/devices/${one.id}`, { method: "DELETE" });
    expect((await first.call("/api/photos")).status).toBe(401);
    expect((await second.call("/api/devices/current", { method: "DELETE" })).status).toBe(200);
    expect((await second.call("/api/photos")).status).toBe(401);
    expect((await third.call("/api/photos")).status).toBe(200);

    const admin = await signedIn("owner");
    await admin.send("/api/people/ana", { blocked: true }, "PATCH");
    expect((await third.call("/api/photos")).status).toBe(401);
    await admin.send("/api/people/ana", { blocked: false }, "PATCH");
    expect((await third.call("/api/photos")).status).toBe(401);
  });
});

describe("asking what is safely stored", () => {
  const stored = async (client: Client, ...contents: string[]) => {
    const hashes = await Promise.all(contents.map((content) => hashToken(content)));
    const res = await client.send("/api/photos/stored", { hashes });
    expect(res.status).toBe(200);
    const answer = ((await res.json()) as { stored: string[] }).stored;
    return contents.filter((_, i) => answer.includes(hashes[i]!));
  };

  it("confirms finished uploads only", async () => {
    const ana = await signedIn("ana");
    await ana.upload("done");
    await ana.reserve("half");
    const trashed = await ana.upload("trashed");
    await ana.send("/api/photos/bulk", { ids: [trashed.id], action: "trash" });
    await (await signedIn("ben")).upload("bens");
    expect(await stored(ana, "done", "half", "trashed", "bens", "never")).toEqual(["done"]);
  });

  it("doesn't trust the database when the file itself is gone or cut short", async () => {
    const ana = await signedIn("ana");
    await ana.upload("lost");
    await ana.upload("short");
    await ana.upload("fine");
    const originals = (await env.BUCKET.list()).objects.filter((o) => o.key.includes("original"));
    for (const { key } of originals) {
      const text = await (await env.BUCKET.get(key))!.text();
      if (text === "lost") await env.BUCKET.delete(key);
      if (text === "short") await env.BUCKET.put(key, bytes("sho"));
    }
    expect(await stored(ana, "lost", "short", "fine")).toEqual(["fine"]);
  });

  it("refuses fingerprints, which don't prove the whole file arrived", async () => {
    const res = await (await signedIn("ana")).send("/api/photos/stored", { hashes: [`p:${"0".repeat(64)}`] });
    expect(res.status).toBe(400);
  });
});
