import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import type { Memory } from "../src/shared";
import { earlierDays, listMemories } from "../src/worker/library";
import { type Client, reset, signedIn } from "./helpers";

let me: Client;
beforeEach(async () => {
  await reset();
  me = await signedIn("owner");
});
const at = (name: string, takenAt: string, extra = {}) => me.upload(name, { takenAt, dateKnown: true, ...extra });
const on = (date: string) => me.names(`onThisDay=${date}`);
const years = (date: string) => me.json<Memory[]>(`/api/memories?date=${date}`);

describe("on this day", () => {
  it("shows the same date in earlier years only, whatever the time of day", async () => {
    await at("first", "2023-12-25T00:00:00");
    const last = await at("last", "2023-12-25T23:59:59");
    const older = await at("older", "2019-12-25T12:00:00");
    await at("today", "2026-12-25T08:00:00");
    await at("future", "2027-12-25T08:00:00");
    await at("before", "2023-12-24T23:59:59");
    await at("after", "2023-12-26T00:00:00");
    expect(await on("2026-12-25")).toEqual(["last", "first", "older"]);
    expect(await years("2026-12-25")).toEqual([
      { year: "2023", count: 2, coverId: last.id },
      { year: "2019", count: 1, coverId: older.id },
    ]);
  });

  it("goes by the date where the person is", async () => {
    await at("eve", "2023-12-31T23:30:00");
    await at("new year", "2023-01-01T00:30:00");
    // One moment, two calendars: still New Year's Eve in Honolulu, already January in Auckland.
    expect(await on("2025-12-31")).toEqual(["eve"]);
    expect(await on("2026-01-01")).toEqual(["new year"]);
  });

  it("brings 29 February back every year", async () => {
    await at("leap", "2024-02-29T10:00:00");
    await at("28th", "2023-02-28T10:00:00");
    await at("march", "2023-03-01T10:00:00");
    expect(await on("2026-02-28")).toEqual(["leap", "28th"]);
    expect(await on("2026-03-01")).toEqual(["march"]);
    expect(await on("2028-02-28")).toEqual(["28th"]);
    expect(await on("2028-02-29")).toEqual(["leap"]);
    expect(earlierDays("2100-02-28")).toContain("2096-02-29"); // 2100 is no leap year
  });

  it("leaves out dates that are only the file's, until someone sets one", async () => {
    const { id } = await at("download", "2020-12-25T10:00:00", { dateKnown: false });
    await at("from an older app", "2021-12-25T10:00:00", { dateKnown: undefined });
    expect(await on("2026-12-25")).toEqual(["from an older app"]);
    await me.send(`/api/photos/${id}`, { description: "x" }, "PATCH");
    expect(await on("2026-12-25")).toEqual(["from an older app"]);
    await me.send(`/api/photos/${id}`, { takenAt: "2020-12-25T10:00:00" }, "PATCH");
    expect(await on("2026-12-25")).toEqual(["from an older app", "download"]);
  });

  it("is empty on a day with nothing, and without what is in the trash", async () => {
    const { id } = await at("a", "2020-06-01T10:00:00");
    expect(await years("2026-06-02")).toEqual([]);
    expect(await on("2026-06-02")).toEqual([]);
    await me.send("/api/photos/bulk", { ids: [id], action: "trash" });
    expect(await years("2026-06-01")).toEqual([]);
    expect(await on("2026-06-01")).toEqual([]);
  });

  it("prefers a favorite as the cover, and pages", async () => {
    const early = await at("early", "2020-06-01T08:00:00");
    for (const n of [1, 2, 3]) await at(`p${n}`, `2020-06-01T1${n}:00:00`);
    await me.send("/api/photos/bulk", { ids: [early.id], action: "favorite" });
    expect(await years("2026-06-01")).toEqual([{ year: "2020", count: 4, coverId: early.id }]);
    const page = await me.list("onThisDay=2026-06-01&limit=3");
    expect((await me.names(`onThisDay=2026-06-01&limit=3&cursor=${page.nextCursor}`))).toEqual(["early"]);
  });

  it("refuses dates that don't exist and shows nobody else's photos", async () => {
    await at("mine", "2020-06-01T10:00:00");
    const bob = await signedIn("bob");
    expect(await bob.json("/api/memories?date=2026-06-01")).toEqual([]);
    expect(await bob.names("onThisDay=2026-06-01")).toEqual([]);
    for (const date of ["", "2026-02-30", "06-01", "2026-06-01T00:00:00"]) {
      expect((await me.call(`/api/memories?date=${date}`)).status, date).toBe(400);
      expect((await me.call(`/api/photos?onThisDay=${date}`)).status, date).toBe(400);
    }
  });

  it("looks up the days instead of reading the whole library", async () => {
    await env.DB.batch(Array.from({ length: 500 }, (_, i) =>
      env.DB.prepare(
        `INSERT INTO photos (id, user_id, hash, status, kind, filename, mime, size, width, height, taken_at, created_at)
         VALUES (?1, 'owner', ?1, 'ready', 'image', 'x', 'image/jpeg', 1, 1, 1, ?2, 1)`,
      ).bind(`bulk${i}`, `2020-0${(i % 9) + 1}-${String((i % 28) + 1).padStart(2, "0")}T10:00:00`)));
    let query = "";
    const DB = {
      prepare: (sql: string) => ({
        bind: (...args: unknown[]) => {
          query = sql;
          return env.DB.prepare(sql).bind(...args);
        },
      }),
    } as unknown as D1Database;
    expect(await listMemories({ ...env, DB }, "owner", "2026-06-01")).toMatchObject([{ year: "2020" }]);
    const plan = await env.DB.prepare(`EXPLAIN QUERY PLAN ${query}`)
      .bind("owner", JSON.stringify(earlierDays("2026-06-01")), "owner").all<{ detail: string }>();
    const steps = plan.results.map((r) => r.detail).join("\n");
    expect(steps).toMatch(/SEARCH p USING .*\(id=\?\)/);
    expect(steps).toMatch(/SEARCH x .*taken_at>\? AND taken_at<\?/);
  });
});
