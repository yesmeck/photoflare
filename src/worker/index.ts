import { Hono, type Context } from "hono";
import { HTTPException } from "hono/http-exception";
import { DAILY_LIMIT, PART_SIZE, VARIANTS, type Album, type Variant } from "../shared";
import { addresses } from "./addresses";
import * as auth from "./auth";
import * as contents from "./contents";
import * as contributors from "./contributors";
import * as dates from "./dates";
import * as devices from "./devices";
import { setupState } from "./installation";
import * as library from "./library";
import { serveMedia } from "./media";
import * as passwords from "./passwords";
import * as people from "./people";
import * as similar from "./similar";
import * as sources from "./sources";
import { mapSettings, serveTile } from "./tiles";
import * as validate from "./validate";

const app = new Hono<auth.AppEnv>();
const YEAR = 60 * 60 * 24 * 365;

const notFound = (): never => {
  throw new HTTPException(404, { message: "Not found" });
};

const signInFirst = (): never => {
  throw new HTTPException(401, { message: "Sign in to continue" });
};

/** A browser by its session cookie, a connected app by its token. */
const whoIs = async (c: Context<auth.AppEnv>): Promise<auth.Session | null> => {
  const bearer = c.req.header("authorization")?.match(/^Bearer ([0-9a-f]{64})$/)?.[1];
  return bearer ? devices.findDevice(c.env, "token", bearer) : auth.getSession(c);
};

/** Per network address, and per network for IPv6, where one connection has countless addresses. `what` is counted apart. */
const limitSignIns = async (c: Context<auth.AppEnv>, what = "") => {
  const ip = c.req.header("cf-connecting-ip") ?? "local";
  const { success } = await c.env.LOGIN_LIMIT.limit({ key: what + auth.networkOf(ip) });
  if (!success) throw new HTTPException(429, { message: "Too many attempts. Wait a minute and try again." });
};

const variantOf = (value: string): Variant =>
  (VARIANTS as readonly string[]).includes(value) ? (value as Variant) : notFound();

app.onError((err, c) => {
  if (err instanceof HTTPException) return c.json({ error: err.message }, err.status);
  // Only the free plan has this one; it says so in the message.
  if (/exceeded D1's free tier daily/i.test(err.message)) {
    return c.json({ error: "The free plan’s daily database limit is used up. It starts again at 00:00 UTC.", code: DAILY_LIMIT }, 503);
  }
  console.error(JSON.stringify({ message: "request failed", path: c.req.path, error: err.message, stack: err.stack }));
  return c.json({ error: "Something went wrong on the server" }, 500);
});
app.notFound((c) => c.json({ error: "Not found" }, 404));

// Cross-site writes are refused even though the session cookie is SameSite=Strict.
app.use(async (c, next) => {
  const origin = c.req.header("origin");
  if (c.req.method !== "GET" && c.req.method !== "HEAD" && origin && origin !== new URL(c.req.url).origin) {
    // `wrangler dev` behind Vite sees another port, so compare against the Host header as well.
    if (!URL.canParse(origin) || new URL(origin).host !== c.req.header("host")) {
      throw new HTTPException(403, { message: "Cross-site request refused" });
    }
  }
  await next();
  if (c.req.path.startsWith("/api/") && !c.res.headers.has("cache-control")) {
    c.header("cache-control", "no-store");
  }
});

// ---- Public: signing in, joining, and albums opened through a share link ----

app.get("/api/session", async (c) => {
  const user = await whoIs(c);
  if (user?.deviceId) c.executionCtx.waitUntil(devices.touch(c.env, user.deviceId));
  if (user) return c.json({ user: { id: user.id, name: user.name, isAdmin: user.isAdmin } });
  return c.json({ user: null, setup: await setupState(c.env) });
});

/** Public, because the sign-in page has to say where someone's passkey may be from. */
app.get("/api/addresses", (c) => c.json(addresses(c.env)));

app.post("/api/auth/login/options", async (c) => {
  await limitSignIns(c);
  return c.json(await auth.loginOptions(c));
});

app.post("/api/auth/login/verify", async (c) => {
  const b = validate.object(await c.req.json());
  await auth.finishLogin(c, validate.credential(b.response));
  return c.json({ ok: true });
});

/** What the browser needs to turn a password into a key; the same answer whether or not the username exists. */
app.post("/api/auth/password/options", async (c) => {
  await limitSignIns(c, "password options ");
  return c.json(await passwords.recipe(c, validate.username(validate.object(await c.req.json()).username)));
});

app.post("/api/auth/password/verify", async (c) => {
  await limitSignIns(c, "password ");
  const b = validate.object(await c.req.json());
  await passwords.signIn(c, validate.username(b.username), validate.passwordKey(b.key));
  return c.json({ ok: true });
});

/** Joining with a password, or setting a new one, by a link. Without a link it is the first person here. */
app.post("/api/auth/password/join", async (c) => {
  await limitSignIns(c, "password ");
  const b = validate.object(await c.req.json());
  const name = validate.text(b.name, "name", 60);
  if (b.first === true) await passwords.claim(c, name, validate.newPassword(b));
  else await passwords.join(c, validate.text(b.token, "token", 100), name, validate.newPassword(b));
  return c.json({ ok: true });
});

app.get("/api/invites/:token", async (c) => {
  const invite = await auth.findInvite(c.env, c.req.param("token"));
  return c.json({ name: invite.name, enrolled: invite.enrolled === 1, username: invite.username });
});

/** A link's token decides whose passkey this will be; without one it is the signed-in user's. */
app.post("/api/auth/register/options", async (c) => {
  const b = validate.object(await c.req.json());
  if (b.first === true) {
    await limitSignIns(c);
    return c.json(await auth.registrationOptions(c, { first: true, name: validate.text(b.name, "name", 60) }));
  }
  if (b.token !== undefined) {
    const by = { token: validate.text(b.token, "token", 100), name: validate.text(b.name, "name", 60) };
    return c.json(await auth.registrationOptions(c, by));
  }
  const user = (await auth.getSession(c)) ?? signInFirst();
  return c.json(await auth.registrationOptions(c, { user }));
});

app.post("/api/auth/register/verify", async (c) => {
  const b = validate.object(await c.req.json());
  const label = validate.text(b.label, "label", 60);
  await auth.finishRegistration(c, validate.credential(b.response), label, await auth.getSession(c));
  return c.json({ ok: true });
});

/** An app trades the code its browser page gave it for its own token. */
app.post("/api/devices/connect", async (c) => {
  await limitSignIns(c);
  const b = validate.object(await c.req.json());
  return c.json(await devices.connect(c.env, validate.text(b.code, "code", 100), validate.text(b.verifier, "verifier", 200)));
});

app.post("/api/logout", async (c) => {
  await auth.endSession(c);
  return c.json({ ok: true });
});

app.get("/api/share/:token", async (c) => {
  const album = (await library.getSharedAlbum(c.env, c.req.param("token"))) ?? notFound();
  const page = await library.listPhotos(c.env, album.userId, { album: album.id }, { cursor: c.req.query("cursor") });
  return c.json({
    title: album.title,
    count: album.count,
    photos: page.photos.map(library.toShared),
    nextCursor: page.nextCursor,
  });
});

app.get("/api/share/:token/media/:id/:variant", async (c) => {
  const variant = variantOf(c.req.param("variant"));
  // Originals carry EXIF, including GPS. Share links only ever get the re-encoded copies.
  if (variant === "original") notFound();
  const row = (await library.getSharedRow(c.env, c.req.param("token"), c.req.param("id"))) ?? notFound();
  return serveMedia(c.env, c.req.raw, row, variant, { maxAge: 3600 });
});

// ---- Everything below needs a session, and only ever touches that user's library and the albums they can add to ----

app.use(async (c, next) => {
  // Image views can't send headers, so apps put a key that only reads files into the address.
  const key = c.req.method === "GET" && c.req.path.startsWith("/media/") ? c.req.query("key") : undefined;
  const user = (key ? await devices.findDevice(c.env, "media", key) : await whoIs(c)) ?? signInFirst();
  if (user.deviceId && !devices.allowed(c.req.path)) {
    throw new HTTPException(403, { message: "Manage your account in a browser" });
  }
  c.set("user", user);
  await next();
});

app.get("/media/:id/:variant", async (c) => {
  const variant = variantOf(c.req.param("variant"));
  const row = (await library.getMediaRow(c.env, c.var.user.id, c.req.param("id"), variant)) ?? notFound();
  // Someone else's photo can leave the album, so browsers don't get to keep it for long, nor learn its file name.
  if (row.user_id !== c.var.user.id) return serveMedia(c.env, c.req.raw, row, variant, { maxAge: 3600 });
  return serveMedia(c.env, c.req.raw, row, variant, { maxAge: YEAR, download: c.req.query("download") !== undefined });
});

app.get("/media/tiles/:z/:x/:y", (c) =>
  serveTile(c.env, new URL(c.req.url).origin, c.req.param("z"), c.req.param("x"), c.req.param("y")));

app.get("/api/summary", async (c) => c.json(await library.summary(c.env, c.var.user.id)));

const filterOf = (query: (name: string) => string | undefined): library.Filter => ({
  q: query("q")?.slice(0, 200),
  tag: query("tag"),
  album: query("album"),
  kind: query("kind"),
  favorite: query("favorite") === "1",
  trash: query("trash") === "1",
  onThisDay: query("onThisDay") === undefined ? undefined : validate.date(query("onThisDay")),
  area: query("area") === undefined ? undefined : validate.area(query("area")),
});

app.get("/api/photos", async (c) => {
  const query = (name: string) => c.req.query(name);
  return c.json(
    await library.listPhotos(c.env, c.var.user.id, filterOf(query), {
      cursor: query("cursor"),
      before: query("before"),
      limit: Number(query("limit")),
    }),
  );
});

/** The photos without a date only for those who ask, because older apps take every entry for a month. */
app.get("/api/months", async (c) => {
  const months = await library.listMonths(c.env, c.var.user.id, filterOf((name) => c.req.query(name)));
  return c.json(c.req.query("undated") === "1" ? months : months.filter(({ month }) => month));
});

/** `date` is the date where the person is, which the server can't know. */
app.get("/api/memories", async (c) => c.json(await library.listMemories(c.env, c.var.user.id, validate.date(c.req.query("date")))));

app.get("/api/places", async (c) => c.json({ ...(await library.places(c.env, c.var.user.id)), attribution: mapSettings(c.env).attribution }));

app.get("/api/places/clusters", async (c) =>
  c.json(await library.listClusters(c.env, c.var.user.id, validate.area(c.req.query("area")), validate.zoom(c.req.query("zoom")))));

app.get("/api/places/unread", async (c) => c.json(await library.listPlaceUnread(c.env, c.var.user.id, c.req.query("after") ?? "")));

app.put("/api/places/:id", async (c) => {
  if (!(await library.setPlace(c.env, c.var.user.id, c.req.param("id"), validate.place(await c.req.json())))) notFound();
  return c.json({ ok: true });
});

app.post("/api/photos", async (c) => c.json(await library.reservePhoto(c.env, c.var.user.id, validate.newPhoto(await c.req.json()))));

/** Which of these files are safely stored at this moment. Apps ask right before deleting their own copy. */
app.post("/api/photos/stored", async (c) => {
  const hashes = validate.hashes((validate.object(await c.req.json())).hashes);
  return c.json({ stored: await library.findStored(c.env, c.var.user.id, hashes) });
});

// ---- Dates that are only a guess ----

app.get("/api/dates", async (c) => c.json(await dates.preview(c.env, c.var.user.id, c.req.query("after") ?? "")));
app.get("/api/dates/count", async (c) => c.json(await dates.count(c.env, c.var.user.id)));
app.post("/api/dates", async (c) => c.json(await dates.apply(c.env, c.var.user.id, validate.dateChanges(validate.object(await c.req.json()).changes))));
app.post("/api/dates/undo", async (c) => c.json(await dates.undo(c.env, c.var.user.id)));

app.post("/api/photos/bulk", async (c) => {
  const { ids, op } = validate.bulkRequest(await c.req.json());
  if (!(await library.bulk(c.env, c.var.user.id, ids, op))) {
    throw new HTTPException(404, { message: "This album is gone, or you can no longer add to it" });
  }
  return c.json({ ok: true });
});

app.get("/api/photos/:id", async (c) => c.json((await library.viewPhoto(c.env, c.var.user.id, c.req.param("id"))) ?? notFound()));

app.patch("/api/photos/:id", async (c) => {
  const b = validate.object(await c.req.json());
  const photo = await library.updatePhoto(c.env, c.var.user.id, c.req.param("id"), {
    description: b.description === undefined ? undefined : validate.text(b.description, "description", 2000, 0),
    takenAt: b.takenAt === undefined ? undefined : validate.dateTime(b.takenAt),
    favorite: b.favorite === undefined ? undefined : b.favorite === true,
    tags: Array.isArray(b.tags) ? b.tags.slice(0, 50).map(validate.tag) : undefined,
  });
  return c.json(photo ?? notFound());
});

// ---- Uploading: reserve a row, send the files, commit ----

/** Finished photos are immutable, so files are only accepted while a row is uploading. */
async function uploading(c: Context<auth.AppEnv>): Promise<library.PhotoRow> {
  const row = (await library.getRow(c.env, c.var.user.id, c.req.param("id") ?? "")) ?? notFound();
  if (row.status !== "uploading") throw new HTTPException(409, { message: "This photo is already uploaded" });
  return row;
}

app.put("/api/uploads/:id/:variant", async (c) => {
  const variant = variantOf(c.req.param("variant"));
  const row = await uploading(c);
  const body = c.req.raw.body;
  const length = Number(c.req.header("content-length"));
  if (!body || !length) throw new HTTPException(400, { message: "Empty upload" });
  if (length > PART_SIZE) throw new HTTPException(413, { message: "Send large files in parts" });

  let contentType = row.mime;
  if (variant !== "original") {
    contentType = c.req.header("content-type") ?? "";
    if (contentType !== "image/webp" && contentType !== "image/jpeg") {
      throw new HTTPException(415, { message: "Previews must be WebP or JPEG" });
    }
  } else if (length !== row.size) {
    throw new HTTPException(400, { message: "File size changed during upload" });
  }
  // With a real SHA-256, R2 itself rejects a file that was corrupted on the way.
  const sha256 = variant === "original" && !row.hash.startsWith("p:") ? row.hash : undefined;
  await c.env.BUCKET.put(library.objectKey(row, variant), body, { httpMetadata: { contentType }, sha256 });
  return c.json({ ok: true });
});

app.post("/api/uploads/:id/multipart", async (c) => {
  const row = await uploading(c);
  const upload = await c.env.BUCKET.createMultipartUpload(library.objectKey(row, "original"), {
    httpMetadata: { contentType: row.mime },
  });
  return c.json({ uploadId: upload.uploadId });
});

app.put("/api/uploads/:id/multipart/:part", async (c) => {
  const row = await uploading(c);
  const part = Number(c.req.param("part"));
  const uploadId = c.req.query("uploadId");
  if (!c.req.raw.body || !uploadId || !Number.isInteger(part) || part < 1 || part > 10_000) {
    throw new HTTPException(400, { message: "Malformed part" });
  }
  const upload = c.env.BUCKET.resumeMultipartUpload(library.objectKey(row, "original"), uploadId);
  return c.json(await upload.uploadPart(part, c.req.raw.body));
});

app.post("/api/uploads/:id/multipart/complete", async (c) => {
  const row = await uploading(c);
  const b = validate.object(await c.req.json());
  const upload = c.env.BUCKET.resumeMultipartUpload(
    library.objectKey(row, "original"),
    validate.text(b.uploadId, "uploadId", 2000),
  );
  const parts = (Array.isArray(b.parts) ? b.parts : []).map((p) => {
    const part = validate.object(p);
    return { partNumber: Number(part.partNumber), etag: validate.text(part.etag, "etag", 200) };
  });
  await upload.complete(parts);
  return c.json({ ok: true });
});

app.post("/api/uploads/:id/commit", async (c) => {
  const row = await uploading(c);
  const photo = await library.commitPhoto(c.env, row);
  if (!photo) throw new HTTPException(409, { message: "The upload is incomplete" });
  return c.json(photo);
});

// ---- Photos that look alike ----

app.get("/api/similar", async (c) => c.json(await similar.listGroups(c.env, c.var.user.id, c.req.query("cursor"))));

app.get("/api/similar/count", async (c) => c.json({ count: await similar.countGroups(c.env, c.var.user.id) }));

app.get("/api/similar/unchecked", async (c) => c.json(await similar.listUnchecked(c.env, c.var.user.id, c.req.query("cursor"))));

/** The Worker can't decode pictures, so whoever uploads or checks a photo says what it looks like. */
app.post("/api/similar/fingerprints", async (c) => {
  await similar.saveFingerprints(c.env, c.var.user.id, validate.fingerprints(validate.object(await c.req.json()).fingerprints));
  return c.json({ ok: true });
});

app.patch("/api/similar/:id", async (c) => {
  const b = validate.object(await c.req.json());
  await similar.keepGroup(c.env, c.var.user.id, c.req.param("id"), b.kept === true);
  return c.json({ ok: true });
});

// ---- Importing: the browser reads each file to prepare it, the Worker copies the original into the reserved row ----

app.use("/api/import/*", async (c, next) => {
  if (!c.var.user.isAdmin) throw new HTTPException(403, { message: "Only the admin can import" });
  await next();
});

app.get("/api/import", async (c) => c.json(await sources.listSources(c.env)));

/** Finished files of exactly this size that were uploaded with a full hash, which a large import can't compare with. */
app.get("/api/import/twins", async (c) => c.json(await library.listTwins(c.env, c.var.user.id, Number(c.req.query("size")))));

app.get("/api/import/:source/files", async (c) => {
  const source = await sources.openSource(c.env, c.req.param("source"));
  return c.json(await source.list({ folder: c.req.query("folder") ?? "", deep: c.req.query("deep") === "1", next: c.req.query("next") }));
});

app.get("/api/import/:source/info", async (c) =>
  c.json((await (await sources.openSource(c.env, c.req.param("source"))).find(c.req.query("id") ?? "")) ?? notFound()));

app.get("/api/import/:source/file", async (c) => sources.serveFile(await sources.openSource(c.env, c.req.param("source")), c.req.raw));

app.post("/api/import/:source/copy/:id", async (c) => {
  const row = await uploading(c);
  const source = await sources.openSource(c.env, c.req.param("source"));
  return c.json(await sources.copyOriginal(c.env, source, row, validate.copyRequest(await c.req.json())));
});

// ---- Albums ----

app.get("/api/albums", async (c) => c.json(await library.listAlbums(c.env, c.var.user.id)));

app.post("/api/albums", async (c) => {
  const b = validate.object(await c.req.json());
  return c.json(await library.createAlbum(c.env, c.var.user.id, validate.text(b.title, "title", 100)), 201);
});

/** The album, for what only its owner may do. */
async function ownAlbum(c: Context<auth.AppEnv>): Promise<Album> {
  const album = (await library.getAlbum(c.env, c.var.user.id, c.req.param("id") ?? "")) ?? notFound();
  if (album.owner !== null) throw new HTTPException(403, { message: "Only the album’s owner can do this" });
  return album;
}

app.patch("/api/albums/:id", async (c) => {
  const { id } = await ownAlbum(c);
  const b = validate.object(await c.req.json());
  if (b.title !== undefined) await library.renameAlbum(c.env, c.var.user.id, id, validate.text(b.title, "title", 100));
  if (typeof b.shared === "boolean") await library.setSharing(c.env, c.var.user.id, id, b.shared);
  return c.json((await library.getAlbum(c.env, c.var.user.id, id)) ?? notFound());
});

app.delete("/api/albums/:id", async (c) => {
  await library.deleteAlbum(c.env, c.var.user.id, (await ownAlbum(c)).id);
  return c.json({ ok: true });
});

// ---- Albums several people can add to ----

app.get("/api/albums/:id/people", async (c) => {
  const album = (await library.getAlbum(c.env, c.var.user.id, c.req.param("id"))) ?? notFound();
  return c.json(await contributors.list(c.env, album.id, album.owner === null));
});

app.post("/api/albums/:id/invites", async (c) => {
  const album = await ownAlbum(c);
  const b = validate.object(await c.req.json());
  return c.json({ token: await contributors.invite(c.env, album.id, validate.text(b.name, "name", 60)) }, 201);
});

app.delete("/api/albums/:id/invites/:invite", async (c) => {
  await contributors.cancelInvite(c.env, (await ownAlbum(c)).id, c.req.param("invite"));
  return c.json({ ok: true });
});

/** The owner removes someone, or a contributor leaves as `me`. */
app.delete("/api/albums/:id/people/:person", async (c) => {
  const me = c.req.param("person") === "me";
  const id = me ? c.req.param("id") : (await ownAlbum(c)).id;
  if (!(await contributors.remove(c.env, id, me ? c.var.user.id : c.req.param("person")))) notFound();
  return c.json({ ok: true });
});

app.get("/api/album-invites/:token", async (c) => c.json(await contributors.findInvite(c.env, c.var.user.id, c.req.param("token"))));

app.post("/api/album-invites/:token", async (c) => c.json(await contributors.accept(c.env, c.var.user.id, c.req.param("token"))));

// ---- Your account ----

app.get("/api/account/passkeys", async (c) => c.json(await people.listPasskeys(c.env, c.var.user)));

app.patch("/api/account", async (c) => {
  const b = validate.object(await c.req.json());
  await people.rename(c.env, c.var.user.id, validate.text(b.name, "name", 60));
  return c.json({ ok: true });
});

app.delete("/api/account/passkeys/:id", async (c) => {
  if (!(await people.removePasskey(c.env, c.var.user.id, c.req.param("id")))) {
    throw new HTTPException(409, { message: "Add another passkey or a password before removing this one." });
  }
  return c.json({ ok: true });
});

/** Signing in again with a passkey, as this person, before changing something that matters. */
app.post("/api/account/confirm/options", async (c) => {
  await limitSignIns(c);
  return c.json(await auth.loginOptions(c, c.var.user));
});

app.post("/api/account/confirm/verify", async (c) => {
  const b = validate.object(await c.req.json());
  await auth.finishLogin(c, validate.credential(b.response), c.var.user);
  return c.json({ ok: true });
});

app.get("/api/account/password", async (c) => c.json(await passwords.info(c.env, c.var.user)));

const currentKey = (b: Record<string, unknown>) => (b.currentKey == null ? null : validate.passwordKey(b.currentKey));

app.put("/api/account/password", async (c) => {
  await limitSignIns(c, "password ");
  const b = validate.object(await c.req.json());
  await passwords.change(c, validate.newPassword(b), currentKey(b));
  return c.json({ ok: true });
});

app.delete("/api/account/password", async (c) => {
  await limitSignIns(c, "password ");
  await passwords.remove(c, currentKey(validate.object(await c.req.json())));
  return c.json({ ok: true });
});

app.post("/api/account/link", async (c) => c.json({ token: await auth.createInvite(c.env, c.var.user.name, c.var.user.id) }));

app.post("/api/account/move", async (c) => {
  const b = validate.object(await c.req.json());
  return c.json({ url: await auth.moveTo(c, validate.text(b.to, "to", 300)) });
});

app.post("/api/devices", async (c) => {
  const b = validate.object(await c.req.json());
  const code = await devices.authorize(c.env, c.var.user.id, validate.text(b.name, "name", 60), validate.sha256(b.challenge, "challenge"));
  return c.json({ code }, 201);
});

app.get("/api/devices", async (c) => c.json(await devices.list(c.env, c.var.user)));

app.delete("/api/devices/:id", async (c) => {
  const id = c.req.param("id");
  await devices.remove(c.env, c.var.user.id, id === "current" ? (c.var.user.deviceId ?? "") : id);
  return c.json({ ok: true });
});

// ---- People, for the admin ----

app.use("/api/people/*", async (c, next) => {
  if (!c.var.user.isAdmin) throw new HTTPException(403, { message: "Only the admin can manage people" });
  await next();
});

app.get("/api/people", async (c) => c.json(await people.listPeople(c.env)));

app.post("/api/people/invites", async (c) => {
  const b = validate.object(await c.req.json());
  return c.json({ token: await auth.createInvite(c.env, validate.text(b.name, "name", 60), null) }, 201);
});

app.delete("/api/people/invites/:id", async (c) => {
  await people.cancelInvite(c.env, c.req.param("id"));
  return c.json({ ok: true });
});

/** For someone who lost every way in: a link with which they add a passkey or set a new password. The admin sets neither. */
app.post("/api/people/:id/link", async (c) => {
  const person = (await people.findPerson(c.env, c.req.param("id"))) ?? notFound();
  return c.json({ token: await auth.createInvite(c.env, person.name, person.id, undefined, true) }, 201);
});

app.patch("/api/people/:id", async (c) => {
  const b = validate.object(await c.req.json());
  if (!(await people.setBlocked(c.env, c.req.param("id"), b.blocked === true))) notFound();
  return c.json({ ok: true });
});

app.delete("/api/people/:id", async (c) => {
  if (!(await people.deletePerson(c.env, c.req.param("id")))) {
    throw new HTTPException(409, { message: "Block this person before deleting them." });
  }
  c.executionCtx.waitUntil(library.purge(c.env));
  return c.json({ ok: true });
});

export default {
  fetch: app.fetch,
  async scheduled({ cron }, env) {
    if (cron === contents.CONTENT_CRON) {
      const { described, failed } = await contents.describePhotos(env);
      if (described + failed > 0) console.log(JSON.stringify({ message: "photos described", described, failed }));
      return;
    }
    const purged = await library.purge(env);
    console.log(JSON.stringify({ message: "purge finished", purged }));
    await contents.queueMissing(env);
  },
} satisfies ExportedHandler<Env>;
