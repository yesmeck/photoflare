// One person's library: what is shown, what is selected and everything that can be done to it.
import { batch, computed, effect, lifecycle, signal, untracked } from "nsh";

import type { Album, BulkAction, Memory, Month, Photo, PhotoGroup, Places, Summary, User } from "../../src/shared";
import { ApiError, bulk, send } from "./api";
import { createFeed, createResource } from "./feed";
import { localDate, plural } from "./format";
import { back, canGoBack, go, route, withQuery } from "./route";
import { askChoice, askConfirm, askText, toast } from "./ui";

export type View = { kind: "all" | "favorites" | "videos" | "trash" | "albums" | "account" | "backup" | "memories" | "map" | "similar" | "import" | "dates" } | { kind: "album" | "people" | "tag" | "place"; value: string };

export function parseView(path: string): View {
  const [, first, second, third] = path.split("/");
  if (first === "favorites" || first === "videos" || first === "trash" || first === "account" || first === "backup" || first === "memories" || first === "similar" || first === "import" || first === "dates") return { kind: first };
  if (first === "albums") return second ? { kind: third === "people" ? "people" : "album", value: second } : { kind: "albums" };
  if (first === "map") return second ? { kind: "place", value: decodeURIComponent(second) } : { kind: "map" };
  if (first === "tags" && second) return { kind: "tag", value: decodeURIComponent(second) };
  return { kind: "all" };
}

export function filterQuery(view: View, q: string, today: string): string {
  const params = new URLSearchParams();
  if (view.kind === "favorites") params.set("favorite", "1");
  if (view.kind === "videos") params.set("kind", "video");
  if (view.kind === "trash") params.set("trash", "1");
  if (view.kind === "memories") params.set("onThisDay", today);
  if (view.kind === "place") params.set("area", view.value);
  if (view.kind === "album") params.set("album", view.value);
  if (view.kind === "tag") params.set("tag", view.value);
  if (q) params.set("q", q);
  return params.toString();
}

export type Edit = { description?: string; takenAt?: string; tags?: string[] };
export type Library = ReturnType<typeof createLibrary>;

export function createLibrary(user: User) {
  const view = computed(() => parseView(route().pathname), { equals: (a, b) => JSON.stringify(a) === JSON.stringify(b) });
  const q = computed(() => route().searchParams.get("q") ?? "");
  const before = computed(() => route().searchParams.get("before"));
  const openId = computed(() => route().searchParams.get("photo"));
  const hasPhotos = computed(() => !["albums", "people", "account", "backup", "map", "similar", "import", "dates"].includes(view().kind));
  const today = signal(localDate());
  effect(() => {
    // The app may stay open past midnight, or sleep through it.
    lifecycle();
    const follow = () => today.set(localDate());
    untracked(follow);
    const timer = setInterval(follow, 60_000);
    return () => clearInterval(timer);
  });
  const query = computed(() => filterQuery(view(), q(), view().kind === "memories" ? today() : ""));

  // Counts change with every edit, the photo list only when it has to be re-read.
  const version = signal(0);
  const counts = signal(0);
  const refresh = () => version.update((v) => v + 1);
  const recount = () => counts.update((v) => v + 1);
  const either = () => version() + counts();

  const feed = createFeed<Photo>(
    () => (hasPhotos() ? `/api/photos?${query()}${before() ? `&before=${encodeURIComponent(before()!)}` : ""}` : null),
    version,
  );
  const similar = createFeed<PhotoGroup>(() => (view().kind === "similar" ? "/api/similar" : null), version);
  const similarCount = createResource<{ count: number }>(() => "/api/similar/count", either);
  /** What can be selected and stepped through on this page. */
  const photos = computed(() => (view().kind === "similar" ? similar.photos().flatMap((g) => g.photos) : feed.photos()));
  const loadMore = () => (view().kind === "similar" ? similar : feed).loadMore();
  const summary = createResource<Summary>(() => "/api/summary", either);
  const albums = createResource<Album[]>(() => "/api/albums", either);
  const months = createResource<Month[]>(() => (hasPhotos() ? `/api/months?undated=1&${query()}` : null), either);
  const memories = createResource<Memory[]>(() => `/api/memories?date=${today()}`, either);
  const places = createResource<Places>(() => (view().kind === "map" ? "/api/places" : null), either);
  const albumId = computed(() => {
    const v = view();
    return v.kind === "album" ? v.value : null;
  });
  const album = computed(() => albums()?.find((a) => a.id === albumId()));
  /** Someone else's photo can only be looked at, and taken out of an album of one's own. */
  const canRemove = (p: Photo) => album() !== undefined && (album()!.owner === null || p.addedBy === null);

  const selected = signal<ReadonlySet<string>>(new Set());
  effect(() => {
    route().pathname;
    q();
    before();
    untracked(() => selected.set(new Set()));
  });

  const attempt = async (run: () => Promise<unknown>) => {
    try {
      await run();
    } catch (err) {
      toast((err as Error).message);
    }
  };

  /** Photos that no longer belong in the current view disappear from it. */
  const leaves = (op: BulkAction) =>
    op.action === "trash" || op.action === "restore" || op.action === "delete" || op.action === "album-remove" ||
    (op.action === "unfavorite" && view().kind === "favorites");

  const apply = (ids: string[], op: BulkAction, done?: string, undo?: () => void) =>
    attempt(async () => {
      await bulk(ids, op);
      const set = new Set(ids);
      batch(() => {
        const open = openId();
        if (open && set.has(open) && leaves(op)) {
          const list = photos();
          const i = list.findIndex((p) => p.id === open);
          const neighbour = list[i + 1] ?? list[i - 1];
          if (neighbour) show(neighbour.id, true);
          else close();
        }
        const change = (list: Photo[]) =>
          leaves(op)
            ? list.filter((p) => !set.has(p.id))
            : list.map((p) => {
                if (!set.has(p.id)) return p;
                if (op.action === "favorite" || op.action === "unfavorite") return { ...p, favorite: op.action === "favorite" };
                if (op.action === "tag") return { ...p, tags: [...new Set([...p.tags, op.tag.toLowerCase()])] };
                return p;
              });
        feed.update(change);
        // Fewer than two photos are no longer alike anything.
        similar.update((groups) =>
          groups
            .map((g) => ({ g, left: change(g.photos) }))
            .map(({ g, left }) => ({ ...g, photos: left, count: g.count - g.photos.length + left.length }))
            .filter((g) => g.count > 1),
        );
        selected.set(new Set());
        recount();
      });
      if (done) toast(done, undo);
    });

  const trash = (ids: string[]) =>
    apply(ids, { action: "trash" }, `${plural(ids.length, "item")} moved to trash`, () => void apply(ids, { action: "restore" }).then(refresh));
  const restore = (ids: string[]) => apply(ids, { action: "restore" }, `${plural(ids.length, "item")} restored`);
  const favorite = (ids: string[], on: boolean) => apply(ids, { action: on ? "favorite" : "unfavorite" });
  const removeFromAlbum = (ids: string[], id: string) =>
    apply(ids, { action: "album-remove", albumId: id }, `${plural(ids.length, "item")} removed from the album`);

  /** Takes a group off the Similar photos page. Nothing happens to its photos, and another one like them brings it back. */
  const keepGroup = (group: PhotoGroup) =>
    attempt(async () => {
      const keep = (kept: boolean) => send("PATCH", `/api/similar/${group.id}`, { kept });
      await keep(true);
      batch(() => {
        similar.update((groups) => groups.filter((g) => g.id !== group.id));
        selected.set(new Set([...selected()].filter((id) => !group.photos.some((p) => p.id === id))));
        recount();
      });
      toast(`Kept all ${group.count}`, () => void attempt(() => keep(false)).then(refresh));
    });

  const destroy = async (ids: string[]) => {
    const sure = await askConfirm({
      title: `Delete ${plural(ids.length, "item")} permanently?`,
      body: "The original files will be erased from storage. This can’t be undone.",
      confirm: "Delete permanently",
    });
    if (sure) await apply(ids, { action: "delete" }, "Deleted permanently");
  };
  const tag = async (ids: string[]) => {
    const name = await askText({
      title: `Add a tag to ${plural(ids.length, "item")}`, label: "Tag", submit: "Add tag", maxLength: 50,
      suggestions: summary()?.tags.map((t) => t.tag),
    });
    if (name) await apply(ids, { action: "tag", tag: name });
  };

  // ---- Albums ----

  const nameAlbum = async (title: string, submit: string) => {
    const name = await askText({ title, label: "Name", submit });
    return name ? send<Album>("POST", "/api/albums", { title: name }) : null;
  };
  const newAlbum = () =>
    attempt(async () => {
      const made = await nameAlbum("New album", "Create");
      if (!made) return;
      recount();
      go(`/albums/${made.id}`);
    });
  const addToAlbum = (ids: string[]) =>
    attempt(async () => {
      const list = albums() ?? [];
      const choice = list.length
        ? await askChoice({ title: "Add to album", choices: list.map((a) => ({ id: a.id, label: a.owner === null ? a.title : `${a.title} (${a.owner}’s)`, note: String(a.count) })), other: "New album" })
        : "other";
      if (choice === null) return;
      const target = choice === "other" ? await nameAlbum("Add to a new album", "Create and add") : list.find((a) => a.id === choice);
      if (target) await apply(ids, { action: "album-add", albumId: target.id }, `${plural(ids.length, "item")} added to ${target.title}`);
    });
  const renameAlbum = (target: Album) =>
    attempt(async () => {
      const title = await askText({ title: "Rename album", label: "Name", initial: target.title, submit: "Rename" });
      if (!title) return;
      await send("PATCH", `/api/albums/${target.id}`, { title });
      recount();
    });
  const deleteAlbum = (target: Album) =>
    attempt(async () => {
      const sure = await askConfirm({
        title: `Delete “${target.title}”?`,
        body: `The photos stay in ${target.contributors ? "the library of whoever added them" : "your library"}.${target.shareToken ? " Its share link will stop working." : ""}`,
        confirm: "Delete album",
      });
      if (!sure) return;
      await send("DELETE", `/api/albums/${target.id}`);
      recount();
      go("/albums", { replace: true });
    });
  const setShared = async (target: Album, shared: boolean): Promise<Album> => {
    const next = await send<Album>("PATCH", `/api/albums/${target.id}`, { shared });
    recount();
    return next;
  };

  const leaveAlbum = (target: Album) =>
    attempt(async () => {
      const sure = await askConfirm({
        title: `Leave “${target.title}”?`,
        body: "The photos you added leave the album with you and stay in your library. To come back you’ll need a new link.",
        confirm: "Leave album",
      });
      if (!sure) return;
      await send("DELETE", `/api/albums/${target.id}/people/me`);
      recount();
      go("/albums", { replace: true });
    });

  // ---- The open photo ----

  const index = computed(() => photos().findIndex((p) => p.id === openId()));
  // A photo opened from a bookmark may not be on a loaded page.
  const lone = createResource<Photo>(() => (openId() && (feed.loaded() || similar.loaded()) && index() < 0 ? `/api/photos/${openId()}` : null), either);
  const photo = computed(() => (openId() ? (photos()[index()] ?? lone()) : null));
  const show = (id: string, replace = false) => go(withQuery({ photo: id }), { replace });
  const close = () => (canGoBack() ? back() : go(withQuery({ photo: null }), { replace: true }));

  // Edits show at once and are sent one at a time, so a slow reply to an older one can never undo a newer one.
  let saving: Promise<void> = Promise.resolve();
  const save = (id: string, patch: Edit) => {
    const dated = patch.takenAt ? { dateFrom: undefined } : {};
    const change = (list: Photo[]) => list.map((p) => (p.id === id ? { ...p, ...patch, ...dated } : p));
    const at = (p: Photo) => (p.dateFrom === "none" ? "" : p.takenAt);
    similar.update((groups) => groups.map((g) => ({ ...g, photos: change(g.photos) })));
    feed.update((photos) => {
      const next = change(photos);
      return patch.takenAt ? next.sort((a, b) => (at(a) < at(b) ? 1 : at(a) > at(b) ? -1 : 0)) : next;
    });
    saving = saving.then(async () => {
      try {
        await send("PATCH", `/api/photos/${id}`, patch);
        recount();
        // With another date it may no longer belong here.
        if (patch.takenAt && (view().kind === "memories" || before() === "0")) refresh();
      } catch (err) {
        toast(err instanceof ApiError && err.status === 0 ? "Not saved: no connection" : `Not saved: ${(err as Error).message}`);
        refresh();
      }
    });
  };

  return {
    user, view, q, before, openId, hasPhotos, feed, similar, similarCount, photos, loadMore, summary, albums, months, today, memories, places, album, albumId, selected, refresh, recount, attempt,
    trash, restore, favorite, removeFromAlbum, destroy, tag, keepGroup, newAlbum, addToAlbum, renameAlbum, deleteAlbum, leaveAlbum, canRemove, setShared,
    index, photo, show, close, save,
  };
}
