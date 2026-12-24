import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Album, Cluster, Photo, Places } from "../src/shared";
import { mapSettings, serveTile } from "../src/worker/tiles";
import { Client, reset, signedIn } from "./helpers";

let me: Client;
beforeEach(async () => {
  await reset();
  me = await signedIn("owner");
});
const nowhere = { lat: null, lon: null };
const at = (name: string, lat: number, lon: number, extra = {}) => me.upload(name, { lat, lon, ...extra });
const WORLD = "-180,-90,180,90";
const clusters = (zoom: number, area = WORLD, who = me) => who.json<Cluster[]>(`/api/places/clusters?zoom=${zoom}&area=${area}`);
const places = (who = me) => who.json<Places>("/api/places");

describe("the map", () => {
  it("gathers what is close together, and comes apart when zoomed in", async () => {
    await at("a", 59.33, 18.06);
    const b = await at("b", 59.34, 18.07, { takenAt: "2025-01-01T00:00:00" });
    await at("sydney", -33.86, 151.2);
    await me.upload("unknown", nowhere);
    const far = await clusters(2);
    expect(far.map((c) => c.count)).toEqual([2, 1]);
    expect(far[0]).toMatchObject({ coverId: b.id, area: [18.06, 59.33, 18.07, 59.34] });
    expect(await clusters(16)).toHaveLength(3);
    expect(await places()).toMatchObject({ located: 3, area: [18.06, -33.86, 151.2, 59.34], unread: 1 });
  });

  it("keeps any number of photos at one place in one cluster that lists exactly them", async () => {
    await env.DB.batch(Array.from({ length: 450 }, (_, i) =>
      env.DB.prepare(
        `INSERT INTO photos (id, user_id, hash, status, kind, filename, mime, size, width, height, taken_at, created_at, lat, lon)
         VALUES (?1, 'owner', ?1, 'ready', 'image', 'x', 'image/jpeg', 1, 1, 1, '2024-01-01T00:00:00', 1, 48.858370123, 2.294481987)`,
      ).bind(`p${i}`)));
    await at("next door", 48.8584, 2.2946);
    const [home, ...others] = await clusters(19);
    expect(home!.count).toBe(450);
    expect(others).toHaveLength(1);
    const query = `area=${home!.area.join(",")}`;
    let seen = 0;
    for (let cursor: string | null = ""; cursor !== null; ) {
      const page = await me.list(`${query}&limit=200${cursor && `&cursor=${cursor}`}`);
      seen += page.photos.length;
      cursor = page.nextCursor;
    }
    expect(seen).toBe(450);
    expect(await me.json(`/api/months?${query}`)).toEqual([{ month: "2024-01", count: 450 }]);
  });

  it("reaches across the 180th meridian and to the poles", async () => {
    await at("fiji", -17.7, 178);
    await at("samoa", -13.8, -172);
    await at("pole", 90, 0);
    expect((await clusters(3, "170,-30,-170,0")).map((c) => c.lon).sort()).toEqual([-172, 178]);
    expect(await me.names("area=170,-30,-170,0")).toHaveLength(2);
    expect(await clusters(3, "-180,85,180,90")).toMatchObject([{ lat: 90, lon: 0, count: 1 }]);
  });

  it("is empty without located photos, and leaves out the trash", async () => {
    expect(await places()).toMatchObject({ located: 0, area: null, unread: 0 });
    const { id } = await at("a", 1, 1);
    await me.send("/api/photos/bulk", { ids: [id], action: "trash" });
    expect(await places()).toMatchObject({ located: 0, area: null });
    expect(await clusters(3)).toEqual([]);
  });

  it("refuses malformed areas and zooms", async () => {
    for (const area of ["", "1,2,3", "1,2,3,4,5", "a,b,c,d", "-181,0,0,0", "0,0,0,91", ",,,"]) {
      expect((await me.call(`/api/photos?area=${area}`)).status, area).toBe(400);
    }
    for (const zoom of ["", "-1", "20", "x"]) expect((await me.call(`/api/places/clusters?area=${WORLD}&zoom=${zoom}`)).status, zoom).toBe(400);
  });
});

describe("filling in locations", () => {
  it("looks at each older file once, and can stop and carry on", async () => {
    const [a, b] = [await me.upload("a", nowhere), await me.upload("b", nowhere)].sort((x, y) => (x.id < y.id ? -1 : 1)) as [Photo, Photo];
    await me.upload("looked at", { ...nowhere, placeRead: true });
    await at("known", 5, 6);
    const unread = (after = "") => me.json<{ id: string }[]>(`/api/places/unread?after=${after}`);
    expect((await unread()).map((p) => p.id)).toEqual([a.id, b.id]);
    expect((await unread(a.id)).map((p) => p.id)).toEqual([b.id]);
    expect((await me.send(`/api/places/${a.id}`, { lat: 10, lon: 20 }, "PUT")).status).toBe(200);
    expect((await unread()).map((p) => p.id)).toEqual([b.id]);
    await me.send(`/api/places/${b.id}`, {}, "PUT");
    expect(await unread()).toEqual([]);
    expect(await places()).toMatchObject({ located: 2, unread: 0 });
    expect(await me.json(`/api/photos/${a.id}`)).toMatchObject({ lat: 10, lon: 20 });
  });

  it("never replaces a known location, and refuses half of one", async () => {
    const { id } = await at("known", 5, 6);
    await me.send(`/api/places/${id}`, { lat: 1, lon: 1 }, "PUT");
    expect(await me.json(`/api/photos/${id}`)).toMatchObject({ lat: 5, lon: 6 });
    for (const body of [{ lat: 1 }, { lat: 91, lon: 0 }, { lat: "1", lon: 1 }]) {
      expect((await me.send(`/api/places/${id}`, body, "PUT")).status).toBe(400);
    }
  });
});

describe("locations are private", () => {
  it("shows other people nothing and lets them change nothing", async () => {
    const { id } = await me.upload("a", nowhere);
    await at("b", 1, 2);
    const bob = await signedIn("bob");
    expect(await places(bob)).toMatchObject({ located: 0, area: null, unread: 0 });
    expect(await clusters(3, WORLD, bob)).toEqual([]);
    expect(await bob.names(`area=${WORLD}`)).toEqual([]);
    expect(await bob.json("/api/places/unread")).toEqual([]);
    expect((await bob.send(`/api/places/${id}`, { lat: 1, lon: 1 }, "PUT")).status).toBe(404);
    for (const path of ["/api/places", `/api/places/clusters?zoom=1&area=${WORLD}`, "/api/places/unread", "/media/tiles/0/0/0"]) {
      expect((await new Client().call(path)).status, path).toBe(401);
    }
  });

  it("stay out of share links, also when asked for by area", async () => {
    const { id } = await at("a", 12.345, 67.89);
    const album = (await (await me.send("/api/albums", { title: "Trip" })).json()) as Album;
    await me.send("/api/photos/bulk", { ids: [id], action: "album-add", albumId: album.id });
    const { shareToken } = (await (await me.send(`/api/albums/${album.id}`, { shared: true }, "PATCH")).json()) as Album;
    const visitor = new Client();
    const plain = await (await visitor.call(`/api/share/${shareToken}`)).text();
    expect(plain).toContain(id);
    expect(plain).not.toMatch(/12\.345|67\.89|"lat"|"lon"|area/);
    // An area filter would let a visitor find a photo's location by trying areas.
    expect(await (await visitor.call(`/api/share/${shareToken}?area=0,0,1,1`)).text()).toBe(plain);
  });
});

describe("map tiles", () => {
  afterEach(() => vi.unstubAllGlobals());
  const serve = (answer: () => Response | Promise<Response>) => {
    const asked: Request[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      asked.push(new Request(url, { headers: init.headers }));
      return answer();
    });
    return asked;
  };

  it("come from the tile server, which learns the site but nothing about the person", async () => {
    const asked = serve(() => new Response("png", { headers: { "content-type": "image/png", "cache-control": "max-age=1000000", "set-cookie": "a=b" } }));
    const res = await me.call("/media/tiles/3/4/2");
    expect([res.status, await res.text()]).toEqual([200, "png"]);
    expect(res.headers.get("cache-control")).toBe("private, max-age=1000000");
    expect(res.headers.get("set-cookie")).toBeNull();
    expect(asked[0]!.url).toBe("https://tile.openstreetmap.org/3/4/2.png");
    expect(Object.fromEntries(asked[0]!.headers)).toEqual({ accept: "image/*", "user-agent": "Photoflare (+https://photos.test)" });
  });

  it("are only asked for where the map has any", async () => {
    const asked = serve(() => new Response("png"));
    for (const path of ["3/8/0", "3/0/8", "20/0/0", "-1/0/0", "1/0/x", "1/0/0.5"]) {
      expect((await me.call(`/media/tiles/${path}`)).status, path).toBe(404);
    }
    expect(asked).toEqual([]);
  });

  it("fail without being kept when the server is down or answers with something else", async () => {
    for (const answer of [
      () => Promise.reject(new Error("down")), () => new Response("busy", { status: 429 }),
      () => new Response("<html>", { headers: { "content-type": "text/html" } }),
    ]) {
      serve(answer);
      const res = await me.call("/media/tiles/0/0/0");
      expect(res.status).toBe(502);
      expect(res.headers.get("cache-control") ?? "").not.toContain("max-age");
    }
  });

  it("come from another server, or none, when wrangler.jsonc says so", async () => {
    const asked = serve(() => new Response("png", { headers: { "content-type": "image/png" } }));
    const other = { ...env, MAP_TILES: "https://maps.test/{z}/{x}/{y}.png", MAP_ATTRIBUTION: "Maps", MAP_CONTACT: "https://me.test" };
    expect(mapSettings(other).attribution).toBe("Maps");
    expect((await serveTile(other, "https://site.test", "1", "0", "1")).status).toBe(200);
    expect(asked[0]!.url).toBe("https://maps.test/1/0/1.png");
    expect(asked[0]!.headers.get("user-agent")).toBe("Photoflare (+https://me.test)");

    await expect(serveTile({ ...env, MAP_TILES: "" } as Env, "https://site.test", "1", "0", "1")).rejects.toMatchObject({ status: 404 });
    expect(asked).toHaveLength(1);
  });
});
