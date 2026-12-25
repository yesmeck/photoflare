import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PART_SIZE, type SourceFile, type SourcePage, type Sources } from "../src/shared";
import { fakeR2, KEY, signatureOf } from "./fake-r2";
import { type Client, reset, signedIn } from "./helpers";
import { ask, importer, memoryStore, query, send, sha256, world } from "./importing";

// Importing from any bucket of the account, with a read-only key and R2's S3-compatible API.

const HOLIDAYS = "bucket:default:holidays";
const SCANS = "bucket:eu:scans";
const { IMPORT_BUCKET: holidays, SCANS: scans } = env;
const { IMPORT_BUCKET: _, ...unbound } = env;
const withKey = { ...unbound, ...KEY } as unknown as Env;
let me: Client;
let r2: ReturnType<typeof fakeR2>;

beforeEach(async () => {
  await reset();
  me = world.me = await signedIn("owner");
  world.env = withKey;
  for (const bucket of [holidays, scans, env.BUCKET]) for (const { key } of (await bucket.list()).objects) await bucket.delete(key);
  r2 = fakeR2([{ name: "holidays", bucket: holidays }, { name: "photos", bucket: env.BUCKET }, { name: "scans", bucket: scans, jurisdiction: "eu" }]);
  vi.stubGlobal("fetch", r2.fetch);
});
// The fake throws on any other method or address as well. This sums up every test.
afterEach(() => {
  expect(r2.asked.filter(({ method, host }) => !["GET", "HEAD"].includes(method) || !host.endsWith(".r2.cloudflarestorage.com"))).toEqual([]);
  vi.unstubAllGlobals();
});

const path = (id: string, rest: string) => `/api/import/${encodeURIComponent(id)}/${rest}`;
const problem = async (vars: object) => ((await (await ask("/api/import", {}, me, { ...unbound, ...vars } as unknown as Env)).json()) as Sources).problem;
const sources = () => send<Sources>("GET", "/api/import");

it("checks signatures the way Amazon documents them", async () => {
  // The first example of "Authenticating Requests: Using the Authorization Header" in the S3 documentation.
  const headers = new Headers({
    range: "bytes=0-9", "x-amz-content-sha256": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855", "x-amz-date": "20130524T000000Z",
    authorization: "AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request,SignedHeaders=host;range;x-amz-content-sha256;x-amz-date,Signature=",
  });
  expect(await signatureOf("GET", "https://examplebucket.s3.amazonaws.com/test.txt", headers, "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY"))
    .toBe("f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41");
});

describe("which buckets there are", () => {
  it("lists all of them, wherever they are kept, but not the library's own", async () => {
    await me.upload("mine");
    expect(await sources()).toEqual({
      sources: [
        { id: HOLIDAYS, name: "holidays", kind: "bucket", jurisdiction: null },
        { id: SCANS, name: "scans", kind: "bucket", jurisdiction: "eu" },
      ],
      byKey: true,
      problem: null,
    });
    const own = await ask(path("bucket:default:photos", "files"));
    expect([own.status, await own.text()]).toEqual([400, expect.stringContaining("the library itself")]);
    const { id } = (await (await me.reserve("a")).res.json()) as { id: string };
    expect((await ask(path("bucket:default:photos", `copy/${id}`), { method: "POST", body: JSON.stringify({ id: "x", version: "1" }) })).status).toBe(400);
  });

  it("doesn't take a copy of the library's files for the library", async () => {
    const mine = (await me.upload("mine")).id;
    const { key } = (await env.BUCKET.list({ prefix: "originals/" })).objects.find((o) => o.key.includes(mine))!;
    await holidays.put(key, await (await env.BUCKET.get(key))!.arrayBuffer(), { customMetadata: { mtime: "1577934245" } });
    expect((await sources()).sources.map((s) => s.name)).toContain("holidays");
  });

  it("offers the bound bucket too, which needs no key", async () => {
    const both = { ...env, ...KEY } as unknown as Env;
    expect(((await (await ask("/api/import", {}, me, both)).json()) as Sources).sources.map((s) => s.id)).toEqual(["r2", HOLIDAYS, "bucket:default:photos", SCANS]);
    r2.instead = () => new Response("<Error><Code>InvalidAccessKeyId</Code></Error>", { status: 403 });
    const broken = (await (await ask("/api/import", {}, me, both)).json()) as Sources;
    expect([broken.sources.map((s) => s.id), broken.problem]).toEqual([["r2"], expect.stringContaining("doesn’t accept the import key")]);
    await holidays.put("a.jpg", "a");
    expect(((await (await ask("/api/import/r2/files", {}, me, both)).json()) as SourcePage).files).toHaveLength(1);
  });

  it("does nothing at all without a key", async () => {
    world.env = unbound as unknown as Env;
    expect(await sources()).toEqual({ sources: [], byKey: false, problem: null });
    expect((await ask(path(HOLIDAYS, "files"))).status).toBe(404);
    expect(r2.asked).toEqual([]);
  });

  it("is for the admin only", async () => {
    const other = await signedIn("other");
    for (const rest of ["files", "info?id=a", "file?id=a&version=1"]) expect((await ask(path(HOLIDAYS, rest), {}, other)).status, rest).toBe(403);
    expect((await ask(path(HOLIDAYS, "copy/x"), { method: "POST", body: "{}" }, other)).status).toBe(403);
    expect((await ask("/api/import", {}, other)).status).toBe(403);
    expect(r2.asked).toEqual([]);
  });
});

describe("a key that doesn't work", () => {
  it("is explained, without giving any of it away", async () => {
    const { R2_IMPORT_SECRET_ACCESS_KEY: secret, R2_IMPORT_ACCESS_KEY_ID: id, R2_IMPORT_ACCOUNT_ID: account } = KEY;
    const logged = vi.spyOn(console, "error");
    const said = [
      [await problem({ ...KEY, R2_IMPORT_SECRET_ACCESS_KEY: "" }), "R2_IMPORT_SECRET_ACCESS_KEY must be set too"],
      [await problem({ R2_IMPORT_ACCESS_KEY_ID: id }), "R2_IMPORT_ACCOUNT_ID and R2_IMPORT_SECRET_ACCESS_KEY must be set too"],
      [await problem({ ...KEY, R2_IMPORT_ACCOUNT_ID: "evil.example/" }), "isn’t an account ID"],
      [await problem({ ...KEY, R2_IMPORT_ACCESS_KEY_ID: "a\nb" }), "isn’t an Access Key ID"],
      [await problem({ ...KEY, R2_IMPORT_SECRET_ACCESS_KEY: "wrong" }), "R2 says: SignatureDoesNotMatch"],
      [await problem({ ...KEY, R2_IMPORT_ACCESS_KEY_ID: "f".repeat(32) }), "R2 says: InvalidAccessKeyId"],
    ];
    for (const [status, code, message] of [[403, "AccessDenied", "It needs the permission “Admin Read only”"], [401, "Unauthorized", "may have expired"], [503, "SlowDown", "can’t answer right now"]] as const) {
      r2.instead = () => new Response(`<Error><Code>${code}</Code><Message>${id} ${secret}</Message></Error>`, { status });
      said.push([await problem(KEY), message]);
    }
    r2.fetch = () => Promise.reject(new Error(`no way to ${account}`));
    vi.stubGlobal("fetch", () => Promise.reject(new Error(`no way to ${account} ${secret}`)));
    said.push([await problem(KEY), "can’t be reached right now"]);
    for (const [is, should] of said) expect(is).toContain(should);
    const all = JSON.stringify([said.map(([is]) => is), logged.mock.calls]);
    for (const part of [secret, id, account]) expect(all).not.toContain(part);
    // Spaces and line breaks from pasting do no harm.
    vi.stubGlobal("fetch", (r2 = fakeR2(r2.buckets)).fetch);
    expect(await problem({ R2_IMPORT_ACCOUNT_ID: ` ${account}\n`, R2_IMPORT_ACCESS_KEY_ID: `${id}\n`, R2_IMPORT_SECRET_ACCESS_KEY: `${secret}\n` })).toBeNull();
  });

  it("pauses an import with the reason, and blames no file", async () => {
    await holidays.put("a.jpg", "a");
    const it = importer(memoryStore());
    await it.check(HOLIDAYS, [""]);
    r2.instead = ({ path }) => (path.includes("a.jpg") ? new Response("<Error><Code>ExpiredToken</Code></Error>", { status: 403 }) : null);
    await it.start(false);
    expect(await it.state()).toMatchObject({ phase: "paused", note: expect.stringContaining("may have expired"), counts: { failed: 0 } });
    r2.instead = null;
    await it.carryOn();
    expect(await it.state()).toMatchObject({ phase: "done", added: 1 });
  });

  it("mentions buckets that may be missing, but not a jurisdiction the account doesn't have", async () => {
    const answer = (status: number) => ({ host }: { host: string }) => (host.includes(".fedramp.") ? new Response("", { status }) : null);
    r2.instead = answer(403);
    expect((await sources()).problem).toBeNull();
    r2.instead = answer(500);
    expect(await sources()).toMatchObject({ problem: expect.stringContaining("may be missing"), sources: { length: 3 } });
  });
});

describe("folders and files", () => {
  const ODD = ["2023 été/Big trip/a b+c%20&=?#.jpg", "照片/七月/図 'x' (1)!*.jpg", "a<b>&amp;/\"q\".jpg", "/lead//double.jpg"];

  it("reads names of every kind", async () => {
    for (const key of ODD) await scans.put(key, key);
    const top = await send<SourcePage>("GET", path(SCANS, "files"));
    expect(top.folders).toEqual(["/", "2023 été/", "a<b>&amp;/", "照片/"]);
    expect((await send<SourcePage>("GET", path(SCANS, `files?${query({ folder: "2023 été/" })}`))).folders).toEqual(["2023 été/Big trip/"]);
    const { files } = await send<SourcePage>("GET", path(SCANS, "files?deep=1"));
    expect(files.map((f) => f.path).sort()).toEqual([...ODD].sort());
    for (const { id, version } of files) {
      expect(await (await ask(path(SCANS, `file?${query({ id, version, type: "image/jpeg" })}`))).text()).toBe(id);
      expect(await send<SourceFile>("GET", path(SCANS, `info?${query({ id })}`))).toMatchObject({ id, version });
    }
  });

  it("can't be led to another bucket or address", async () => {
    await env.BUCKET.put("secret.jpg", "s");
    await holidays.put("a.jpg", "a");
    r2.asked.length = 0;
    for (const id of ["../photos/secret.jpg", "x/../../photos/secret.jpg", "./a.jpg", "..", "a/%2e%2e/b/../../../photos/secret.jpg"]) {
      const res = await ask(path(HOLIDAYS, `file?${query({ id, version: "1" })}`));
      expect([res.status, await res.text()], id).toEqual([400, expect.stringContaining("can’t be read")]);
    }
    expect((await ask(path(HOLIDAYS, "info?id="))).status).toBe(404);
    for (const id of ["bucket:default:../photos", "bucket:evil.example#:holidays", "bucket:default:holidays:x", "bucket:default:a/b", "bucket:default:", "bucket::holidays", "holidays"]) {
      expect((await ask(path(id, "files"))).status, id).toBe(404);
    }
    // At most a look whether "holidays" is the library's own bucket.
    expect(r2.asked.filter((a) => a.method === "GET" || !a.path.startsWith("/holidays/secret.jpg"))).toEqual([]);
    const gone = await ask(path("bucket:default:nowhere", "files"));
    expect([gone.status, await gone.text()]).toEqual([404, expect.stringContaining("isn’t there any more")]);
    const elsewhere = await ask(path("bucket:default:scans", "files"));
    expect(elsewhere.status).toBe(404);
  });

  it("goes on over many pages, of folders and of files", async () => {
    const names = Array.from({ length: 503 }, (_, i) => `f${String(i).padStart(4, "0")}/x.jpg`);
    await Promise.all(names.map((name) => holidays.put(name, "x")));
    const all = async (deep: string) => {
      const seen: string[] = [];
      let next: string | null = null;
      let pages = 0;
      do {
        const page: SourcePage = await send("GET", path(HOLIDAYS, `files?${query({ deep, ...(next && { next }) })}`));
        seen.push(...page.folders, ...page.files.map((f) => f.path));
        if (deep === "1" && page.next) expect(page.next).toBe(page.files.at(-1)!.path);
        next = page.next;
        pages++;
      } while (next);
      expect(pages).toBeGreaterThan(1);
      return seen;
    };
    expect(await all("0")).toEqual(names.map((name) => name.replace("x.jpg", "")));
    expect(await all("1")).toEqual(names);
  });

  it("serves ranges, notices changes, and tells the file's own time", async () => {
    const { etag: version } = (await holidays.put("a.jpg", "0123456789", { customMetadata: { mtime: "1577934245.5" } }))!;
    const url = path(HOLIDAYS, `file?${query({ id: "a.jpg", version, type: "image/jpeg" })}`);
    const part = await ask(url, { headers: { range: "bytes=2-4" } });
    expect([part.status, await part.text(), part.headers.get("content-range"), part.headers.get("x-file-time"), part.headers.get("x-file-time-own")])
      .toEqual([206, "234", "bytes 2-4/10", "1577934245500", "1"]);
    await holidays.put("a.jpg", "9876543210");
    expect((await ask(url)).status).toBe(409);
    expect((await ask(url, { headers: { range: "bytes=0-1" } })).status).toBe(409);
  });
});

describe("an import with a key", () => {
  it("brings in chosen folders, with albums and dates, and changes nothing", async () => {
    const mtime = { customMetadata: { mtime: "1577934245" } };
    await scans.put("2023 été/a.jpg", "a", mtime);
    await scans.put("照片/b.jpg", "b");
    await scans.put("照片/again.jpg", "a");
    await scans.put("照片/noext", "n");
    await scans.put("照片/notes.txt", "t");
    await scans.put("other/c.jpg", "c");
    const before = (await scans.list({ include: ["customMetadata"] })).objects.map((o) => [o.key, o.version, o.uploaded.getTime()]);
    const it = importer(memoryStore());
    await it.check(SCANS, ["2023 été/", "照片/"]);
    // Whether "noext" is a photo only shows once its turn comes.
    expect((await it.state())!.total).toEqual({ files: 4, bytes: 4, unsupported: 1 });
    await it.start(true);
    expect(await it.state()).toMatchObject({ phase: "done", added: 2, known: 1, counts: { skipped: 2, failed: 0 } });
    expect((await it.issues("date", "")).map((i) => [i.path, i.reason.includes("last changed")])).toEqual([["2023 été/a.jpg", true], ["照片/b.jpg", false]]);
    // The time it was put into the bucket says nothing about the photo, so that one has no date.
    expect((await world.me.list()).photos.map((p) => [p.filename, p.dateFrom])).toEqual([["a.jpg", "file"], ["b.jpg", "none"]]);
    const { photos } = await me.list();
    expect(photos.map((p) => p.filename).sort()).toEqual(["a.jpg", "b.jpg"]);
    expect(photos.find((p) => p.filename === "a.jpg")!.takenAt).toBe("2020-01-02T03:04:05");
    expect((await scans.list({ include: ["customMetadata"] })).objects.map((o) => [o.key, o.version, o.uploaded.getTime()])).toEqual(before);
  });

  it("goes on later, and keeps the progress of each bucket apart", async () => {
    // The same names and contents in both.
    for (const bucket of [holidays, scans]) await Promise.all(Array.from({ length: 60 }, (_, i) => bucket.put(`d/${String(i).padStart(2, "0")}.jpg`, `${i}`)));
    const store = memoryStore();
    let seen = 0;
    const first = importer(store, () => { if (++seen === 45) first.stop(); });
    await first.check(HOLIDAYS, [""]);
    await first.start(false);
    const paused = (await first.state())!;
    expect(paused).toMatchObject({ phase: "paused", source: HOLIDAYS });
    const second = importer(store);
    await second.carryOn();
    expect(await second.state()).toMatchObject({ phase: "done", added: 60 });
    expect(second.brought).toHaveLength(60 - paused.added);
    const other = importer(store);
    await other.check(SCANS, [""]);
    await other.start(false);
    // Not taken for done because of the other bucket, but recognised by the library.
    expect(other.brought).toHaveLength(60);
    expect(await other.state()).toMatchObject({ added: 0, known: 60 });
    const back = importer(store);
    await back.check(HOLIDAYS, [""]);
    await back.start(false);
    expect(back.brought).toEqual([]);
  });

  it("copies large files in parts, byte for byte, passing them on without holding them", async () => {
    const data = new Uint8Array(PART_SIZE + 5);
    for (let i = 0; i < data.length; i += 4096) data[i] = i / 4096;
    data.set([1, 2, 3, 4, 5], PART_SIZE);
    const { etag: version } = (await holidays.put("big.mp4", data))!;
    const { res } = await me.reserve("big", { hash: `p:${"b".repeat(64)}`, size: data.length, mime: "video/mp4", filename: "big.mp4" });
    const { id } = (await res.json()) as { id: string };
    const { uploadId } = await send<{ uploadId: string }>("POST", `/api/uploads/${id}/multipart`);
    const parts = [];
    for (const number of [1, 2]) {
      r2.asked.length = 0;
      parts.push(await send("POST", path(HOLIDAYS, `copy/${id}`), { id: "big.mp4", version, part: { number, uploadId } }));
      // One request for the part, and the first time one more to see that this isn't the library's own bucket.
      expect(r2.asked.length).toBeLessThanOrEqual(2);
    }
    await send("POST", `/api/uploads/${id}/multipart/complete`, { uploadId, parts });
    expect(await sha256(await (await env.BUCKET.get(`originals/${id}.mp4`))!.arrayBuffer())).toBe(await sha256(data));
  });
});

it("has one place that signs, and none that writes", () => {
  const files = (import.meta as unknown as { glob: (pattern: string, options: object) => object }).glob("../src/worker/*.ts", { query: "?raw", import: "default", eager: true }) as Record<string, string>;
  const using = (text: string) => Object.entries(files).filter(([, code]) => code.includes(text)).map(([name]) => name);
  for (const text of ["aws4fetch", "R2_IMPORT_SECRET_ACCESS_KEY", "cloudflarestorage"]) expect(using(text), text).toEqual(["../src/worker/s3.ts"]);
  expect(files["../src/worker/s3.ts"]!.match(/new AwsV4Signer/g)).toHaveLength(1);
});
