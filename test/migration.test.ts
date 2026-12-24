import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { expect, it } from "vitest";

it("moves an existing library to the admin without losing anything", async () => {
  const [init, ...rest] = env.TEST_MIGRATIONS;
  await applyD1Migrations(env.DB, [init!]);
  const photo = (id: string, extra = "NULL") =>
    `INSERT INTO photos (id, hash, status, kind, filename, mime, size, width, height, taken_at, created_at, lat, description, favorite, deleted_at)
     VALUES ('${id}', 'hash-${id}', 'ready', 'image', '${id}.jpg', 'image/jpeg', 5, 4, 3, '2024-01-01T00:00:00', 7, 1.5, 'words', 1, ${extra})`;
  await env.DB.batch(
    [
      photo("p1"), photo("p2"), photo("p3", "99"),
      "INSERT INTO albums VALUES ('al', 'Trip', 8, 'share')",
      "INSERT INTO photo_tags VALUES ('p1', 'sea'), ('p1', 'sun'), ('p2', 'sea')",
      "INSERT INTO album_photos VALUES ('al', 'p1'), ('al', 'p2')",
    ].map((sql) => env.DB.prepare(sql)),
  );
  const read = async () =>
    Promise.all(["photos ORDER BY id", "albums", "photo_tags ORDER BY photo_id, tag", "album_photos ORDER BY photo_id"]
      .map(async (t) => (await env.DB.prepare(`SELECT * FROM ${t}`).all()).results));
  const before = await read();
  expect(before.map((rows) => rows.length)).toEqual([3, 1, 3, 2]);

  await applyD1Migrations(env.DB, [init!, ...rest]);
  const after = await read();
  expect(after.slice(0, 2).flat().every((row) => row.user_id === "owner")).toBe(true);
  // Later migrations may add columns, but never change what was there.
  expect(after).toMatchObject(before);
  expect((await env.DB.prepare("PRAGMA foreign_key_check").all()).results).toEqual([]);

  expect((await env.DB.prepare("SELECT photo_id FROM photo_contents WHERE words IS NULL ORDER BY photo_id").all()).results)
    .toEqual([{ photo_id: "p1" }, { photo_id: "p2" }, { photo_id: "p3" }]);

  // The rebuilt foreign keys still cascade.
  await env.DB.prepare("DELETE FROM photos WHERE id = 'p1'").run();
  expect((await read()).map((rows) => rows.length)).toEqual([2, 1, 1, 1]);
});
