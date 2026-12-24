import { createScheduledController } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import type { Album, Summary } from "../src/shared";
import worker from "../src/worker/index";
import { callsPerDay, CONTENT_CRON, contentWord, contentWords, describePhotos, queueMissing } from "../src/worker/contents";
import { summary } from "../src/worker/library";
import { Client, reset, signedIn } from "./helpers";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** Noon, so that a few hours later is still the same day. */
const NOON = Date.UTC(2030, 0, 1, 12);

type Reply = string | null | Error;
/** Stands in for Workers AI. Uploads by the test client have "thumb <name>" as their thumbnail, so it can tell them apart. */
class FakeAI {
  seen: string[] = [];
  constructor(readonly reply: (name: string) => Reply) {}
  run = async (_model: string, input: { messages: { content: { image_url?: { url: string } }[] }[] }) => {
    const url = input.messages[0]!.content[0]!.image_url!.url;
    expect(url).toMatch(/^data:image\/webp;base64,/);
    const name = atob(url.split(",")[1]!).replace("thumb ", "");
    this.seen.push(name);
    const content = this.reply(name);
    if (content instanceof Error) throw content;
    return { choices: [{ message: { content } }] };
  };
}
const withAI = (ai: FakeAI, perDay: unknown = 1000) => ({ ...env, AI: ai, CONTENT_SEARCH_PER_DAY: perDay }) as unknown as Env;

let me: Client;
beforeEach(async () => {
  await reset();
  await env.DB.prepare("DELETE FROM content_usage").run();
  me = await signedIn("owner");
});

describe("finding photos by content", () => {
  it("finds an upload by what the AI saw, together with the other filters", async () => {
    const a = await me.upload("IMG_1", { takenAt: "2023-07-01T10:00:00" });
    await me.upload("IMG_2");
    const ai = new FakeAI((name) => (name === "IMG_1" ? "Beach, sea, birthday cake, people." : "receipt, paper, card"));
    expect(await describePhotos(withAI(ai), NOON)).toEqual({ described: 2, failed: 0 });

    expect(await me.names("q=beach")).toEqual(["IMG_1"]);
    expect(await me.names("q=Beaches")).toEqual(["IMG_1"]);
    expect(await me.names("q=person")).toEqual(["IMG_1"]);
    expect(await me.names("q=receipts")).toEqual(["IMG_2"]);
    expect(await me.names("q=beach%202023-07")).toEqual(["IMG_1"]);
    expect(await me.names("q=beach%20receipt")).toEqual([]);
    expect(await me.names("q=car")).toEqual([]); // Not "card".
    expect(await me.names("q=beach&favorite=1")).toEqual([]);
    expect(await (await me.call("/api/months?q=beach")).json()).toEqual([{ month: "2023-07", count: 1 }]);
    expect(await me.names("q=!!!")).toEqual([]);

    await me.send("/api/photos/bulk", { ids: [a.id], action: "trash" });
    expect(await me.names("q=beach")).toEqual([]);
  });

  it("never finds someone else's photos, or shows words through a share link", async () => {
    const other = await signedIn("other");
    await me.upload("mine");
    const theirs = await other.upload("theirs");
    await describePhotos(withAI(new FakeAI(() => "beach")), NOON);

    expect(await me.names("q=beach")).toEqual(["mine"]);
    expect(await other.names("q=beach")).toEqual(["theirs"]);
    const album = (await (await other.send("/api/albums", { title: "Trip" })).json()) as Album;
    await other.send("/api/photos/bulk", { ids: [theirs.id], action: "album-add", albumId: album.id });
    expect(await me.names(`q=beach&album=${album.id}`)).toEqual([]);
    expect(await (await me.call("/api/months?q=beach")).json()).toEqual([{ month: "2024-05", count: 1 }]);

    const { shareToken } = (await (await other.send(`/api/albums/${album.id}`, { shared: true }, "PATCH")).json()) as Album;
    expect(await (await new Client().call(`/api/share/${shareToken}?q=beach`)).text()).not.toContain("beach");
    expect((await new Client().call("/api/photos?q=beach")).status).toBe(401);
  });
});

describe("cost control", () => {
  it("is off as configured, and for anything that isn't a positive number", async () => {
    await me.upload("a");
    const ai = new FakeAI(() => "beach");
    expect(callsPerDay(env)).toBe(0);
    for (const off of [env.CONTENT_SEARCH_PER_DAY, 0, "0", "", "off", -5, null]) await describePhotos(withAI(ai, off), NOON);
    expect(ai.seen).toEqual([]);
    expect((await me.json<Summary>("/api/summary")).contentWaiting).toBeNull();
    // The real cron handler with the shipped configuration.
    await worker.scheduled(createScheduledController({ cron: CONTENT_CRON }), env);
    expect((await env.DB.prepare("SELECT * FROM content_usage").all()).results).toEqual([]);
  });

  it("looks at each photo once, even when runs overlap", async () => {
    for (let i = 0; i < 6; i++) await me.upload(`p${i}`);
    const ai = new FakeAI(() => "beach");
    await Promise.all([describePhotos(withAI(ai), NOON), describePhotos(withAI(ai), NOON)]);
    await describePhotos(withAI(ai), NOON + 40 * DAY);
    await queueMissing(env);
    await describePhotos(withAI(ai), NOON + 41 * DAY);
    expect(ai.seen.toSorted()).toEqual(["p0", "p1", "p2", "p3", "p4", "p5"]);
    // Uploading the same file again is a duplicate, not a new photo.
    await me.reserve("p0");
    await describePhotos(withAI(ai), NOON + 42 * DAY);
    expect(ai.seen).toHaveLength(6);
  });

  it("stays under the daily limit and carries on the next day", async () => {
    for (let i = 0; i < 5; i++) await me.upload(`p${i}`);
    const ai = new FakeAI(() => "beach");
    for (let i = 0; i < 3; i++) await describePhotos(withAI(ai, "2"), NOON);
    expect(ai.seen).toHaveLength(2);
    // Deleting photos doesn't free up more calls.
    await env.DB.prepare("DELETE FROM photos WHERE id IN (SELECT photo_id FROM photo_contents WHERE words IS NOT NULL)").run();
    await describePhotos(withAI(ai, "2"), NOON);
    expect(ai.seen).toHaveLength(2);
    await describePhotos(withAI(ai, "2"), NOON + DAY);
    expect(ai.seen).toHaveLength(4);
  });

  it("gives up on a photo after three attempts, spaced apart", async () => {
    await me.upload("bad");
    const ai = new FakeAI(() => new Error("3007: Request timeout"));
    const attemptsAt = async (time: number) => {
      await describePhotos(withAI(ai), time);
      return ai.seen.length;
    };
    expect(await attemptsAt(NOON)).toBe(1);
    expect(await attemptsAt(NOON + HOUR / 2)).toBe(1);
    expect(await attemptsAt(NOON + HOUR)).toBe(2);
    expect(await attemptsAt(NOON + 3 * HOUR)).toBe(2);
    expect(await attemptsAt(NOON + 3 * DAY)).toBe(3);
    expect(await attemptsAt(NOON + 99 * DAY)).toBe(3);
  });

  it("counts an answer without words as a failure", async () => {
    await me.upload("a");
    for (const reply of [null, "", " ,, "]) {
      await env.DB.prepare("UPDATE photo_contents SET retry_at = 0").run();
      expect(await describePhotos(withAI(new FakeAI(() => reply)), NOON)).toEqual({ described: 0, failed: 1 });
    }
    expect((await env.DB.prepare("SELECT attempts, words FROM photo_contents").first())).toEqual({ attempts: 3, words: null });
  });

  it("stops at an account-wide refusal without blaming the photos", async () => {
    for (let i = 0; i < 12; i++) await me.upload(`p${i}`);
    const quota = new FakeAI(() => new Error("3036: You have used up your daily free allocation of 10,000 neurons."));
    for (let hour = 0; hour < 5; hour++) await describePhotos(withAI(quota), NOON + hour * 2 * HOUR);
    expect(quota.seen.length).toBeLessThanOrEqual(5 * 4);
    expect((await env.DB.prepare("SELECT max(attempts) AS n FROM photo_contents").first("n"))).toBe(0);
    expect(await describePhotos(withAI(new FakeAI(() => "beach")), NOON + 2 * DAY)).toEqual({ described: 12, failed: 0 });
  });

  it("stops a run in which photo after photo fails", async () => {
    for (let i = 0; i < 12; i++) await me.upload(`p${i}`);
    const ai = new FakeAI(() => new Error("something new"));
    await describePhotos(withAI(ai), NOON);
    expect(ai.seen.length).toBeLessThan(8);
  });
});

describe("the backfill", () => {
  it("picks up existing photos where it left off, newest first", async () => {
    for (let i = 0; i < 25; i++) await me.upload(`p${i}`);
    // As if uploaded before the feature existed and missed by the migration.
    await env.DB.batch([
      env.DB.prepare("DELETE FROM photo_contents"),
      env.DB.prepare("UPDATE photos SET created_at = CAST(substr(filename, 2) AS INTEGER)"),
    ]);
    await queueMissing(env);
    await me.upload("new");
    const ai = new FakeAI(() => "beach");
    expect((await summary(withAI(ai), "owner")).contentWaiting).toBe(26);
    expect((await describePhotos(withAI(ai), NOON)).described).toBe(20);
    expect(ai.seen[0]).toBe("new");
    expect(ai.seen).toContain("p24");
    expect(ai.seen).not.toContain("p0");
    expect((await summary(withAI(ai), "owner")).contentWaiting).toBe(6);
    expect((await describePhotos(withAI(ai), NOON)).described).toBe(6);
    expect(new Set(ai.seen).size).toBe(26);
    expect((await summary(withAI(ai), "owner")).contentWaiting).toBe(0);
  });

  it("leaves out trash, unfinished uploads and blocked people", async () => {
    const other = await signedIn("other");
    await other.upload("blocked");
    const { id } = await me.upload("trashed");
    await me.send("/api/photos/bulk", { ids: [id], action: "trash" });
    await me.reserve("unfinished");
    await env.DB.prepare("UPDATE users SET status = 'blocked' WHERE id = 'other'").run();
    const ai = new FakeAI(() => "beach");
    await describePhotos(withAI(ai), NOON);
    expect(ai.seen).toEqual([]);
    expect((await env.DB.prepare("SELECT * FROM content_usage").all()).results).toEqual([]);

    await me.send("/api/photos/bulk", { ids: [id], action: "restore" });
    await describePhotos(withAI(ai), NOON);
    expect(ai.seen).toEqual(["trashed"]);
  });

  it("reads only the waiting photos, not the whole table", async () => {
    const { results } = await env.DB.prepare(
      `EXPLAIN QUERY PLAN SELECT c.photo_id FROM photo_contents c CROSS JOIN photos p ON p.id = c.photo_id JOIN users u ON u.id = p.user_id
       WHERE c.words IS NULL AND c.attempts < 3 AND c.retry_at <= 1 AND p.status = 'ready' AND u.status = 'active' ORDER BY c.queued_at DESC LIMIT 1`,
    ).all<{ detail: string }>();
    const plan = results.map((r) => r.detail).join("\n");
    expect(plan).toContain("photo_contents_waiting");
    expect(plan).not.toContain("TEMP B-TREE");
  });
});

it("stores words the way they are looked up", () => {
  expect(contentWords("1. Beach\n2. sand; Birthday cake, a T-shirt, beaches")).toEqual(["1", "beach", "2", "sand", "birthday", "cake", "tshirt"]);
  expect(contentWords(Array.from({ length: 99 }, (_, i) => `w${i}`).join())).toHaveLength(40);
  for (const [one, many] of [["cookie", "cookies"], ["city", "cities"], ["glass", "glasses"], ["child", "children"], ["dish", "dishes"], ["pie", "pies"]]) {
    expect(contentWord(many!)).toBe(contentWord(one!));
  }
  expect(contentWord("sky")).not.toBe(contentWord("ski"));
});
