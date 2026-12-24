import { useCallback, useEffect, useRef, useState, type DragEvent } from "react";
import { TRASH_DAYS, type Album, type BulkAction, type Month, type Photo, type Summary, type User } from "../shared";
import { Account, Join, SignIn } from "./account";
import { bulk, mediaUrl, request, send, setSignedOutHandler } from "./api";
import { formatBytes, formatMonth, plural } from "./format";
import { Grid, Timeline } from "./grid";
import { navigate, useFeed, useResource, useUrl } from "./hooks";
import { ACCEPT, filesFromDrop } from "./ingest";
import { Details, Lightbox, OwnerMedia } from "./lightbox";
import { SharedAlbum } from "./shared-album";
import { ConfirmDialog, CopyDialog, Dialog, Icon, IconButton, Link, TextDialog, type IconName } from "./ui";
import { UploadPanel, useUploads } from "./uploads";

export function App() {
  const [, page, token] = useUrl().pathname.split("/");
  return page === "s" && token ? <SharedAlbum token={token} /> : <Gate joining={page === "join" ? token : undefined} />;
}

function Gate({ joining }: { joining?: string }) {
  const [user, setUser] = useState<User | null | undefined>(undefined);
  const [error, setError] = useState("");
  const load = useCallback(() => {
    setError("");
    request<{ user: User | null }>("/api/session").then((s) => setUser(s.user), (e: Error) => setError(e.message));
  }, []);
  useEffect(() => {
    setSignedOutHandler(() => setUser(null));
    load();
  }, [load]);

  if (error) {
    return (
      <main className="empty">
        <h1>Photoflare didn’t load</h1>
        <p>{error}</p>
        <button type="button" className="button" onClick={load}>Try again</button>
      </main>
    );
  }
  if (joining) return <Join token={joining} onDone={load} />;
  if (user === undefined) return null;
  if (user === null) return <SignIn onDone={load} />;
  // Keyed, so nothing of one person's library survives into another's session.
  return <Library key={user.id} user={user} onUserChange={load} onSignOut={() => void send("POST", "/api/logout").finally(() => { navigate("/", true); setUser(null); })} />;
}

type View = { kind: "all" | "favorites" | "videos" | "trash" | "albums" | "account" } | { kind: "album" | "tag"; value: string };

function parseView(path: string): View {
  const [, first, second] = path.split("/");
  if (first === "favorites" || first === "videos" || first === "trash") return { kind: first };
  if (first === "account") return { kind: "account" };
  if (first === "albums") return second ? { kind: "album", value: second } : { kind: "albums" };
  if (first === "tags" && second) return { kind: "tag", value: decodeURIComponent(second) };
  return { kind: "all" };
}

function filterQuery(view: View, q: string): string {
  const params = new URLSearchParams();
  if (view.kind === "favorites") params.set("favorite", "1");
  if (view.kind === "videos") params.set("kind", "video");
  if (view.kind === "trash") params.set("trash", "1");
  if (view.kind === "album") params.set("album", view.value);
  if (view.kind === "tag") params.set("tag", view.value);
  if (q) params.set("q", q);
  return params.toString();
}

type Ask =
  | { type: "album-new" | "album-rename" | "album-delete" | "share" }
  | { type: "add-to-album" | "tag" | "destroy"; ids: string[] };

interface Toast {
  text: string;
  undo?: () => void;
}

const EMPTY_TEXT: Record<View["kind"], [string, string]> = {
  all: ["Your library is empty", "Drop photos, videos or whole folders anywhere on this page, or use Upload."],
  favorites: ["No favorites yet", "Open a photo and press F, or tap its heart, to keep it here."],
  videos: ["No videos yet", "Videos you upload show up here as well as in the library."],
  trash: ["The trash is empty", `Deleted photos wait here for ${TRASH_DAYS} days before they’re gone for good.`],
  album: ["This album is empty", "Drop photos here, or select some in the library and choose Add to album."],
  albums: ["No albums yet", "Make one to group photos or share them with a link."],
  account: ["", ""],
  tag: ["Nothing has this tag", "Tags are added from a photo’s details."],
};

function Library({ user, onUserChange, onSignOut }: { user: User; onUserChange: () => void; onSignOut: () => void }) {
  const url = useUrl();
  const view = parseView(url.pathname);
  const q = url.searchParams.get("q") ?? "";
  const before = url.searchParams.get("before");
  const openId = url.searchParams.get("photo");

  const [version, setVersion] = useState(0);
  const refresh = useCallback(() => setVersion((v) => v + 1), []);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [ask, setAsk] = useState<Ask | null>(null);
  const [toast, setToast] = useState<Toast | null>(null);
  const [dragging, setDragging] = useState(false);

  const hasPhotos = view.kind !== "albums" && view.kind !== "account";
  const query = filterQuery(view, q);
  const feed = useFeed<Photo>(`/api/photos?${query}${before ? `&before=${encodeURIComponent(before)}` : ""}`, version);
  // Counts change with every edit, the photo list only when it has to be re-read.
  const [counts, setCounts] = useState(0);
  const recount = useCallback(() => setCounts((c) => c + 1), []);
  const summary = useResource<Summary>("/api/summary", version + counts);
  const albums = useResource<Album[]>("/api/albums", version + counts);
  const months = useResource<Month[]>(!hasPhotos ? null : `/api/months?${query}`, version + counts);
  const album = view.kind === "album" ? albums?.find((a) => a.id === view.value) : undefined;
  const albumId = view.kind === "album" ? view.value : null;
  const uploads = useUploads(refresh);

  useEffect(() => setSelected(new Set()), [url.pathname, q, before]);
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 7000);
    return () => clearTimeout(timer);
  }, [toast]);

  const attempt = async (run: () => Promise<void>) => {
    try {
      await run();
    } catch (err) {
      setToast({ text: (err as Error).message });
    }
  };

  /** Photos that no longer belong in the current view disappear from it. */
  const leaves = (op: BulkAction) =>
    op.action === "trash" || op.action === "restore" || op.action === "delete" || op.action === "album-remove" ||
    (op.action === "unfavorite" && view.kind === "favorites");

  const apply = (ids: string[], op: BulkAction, done?: Toast) =>
    attempt(async () => {
      if (openId && ids.includes(openId) && leaves(op)) {
        const i = feed.photos.findIndex((p) => p.id === openId);
        const neighbour = feed.photos[i + 1] ?? feed.photos[i - 1];
        await bulk(ids, op);
        if (neighbour) show(neighbour.id, true);
        else close();
      } else {
        await bulk(ids, op);
      }
      const set = new Set(ids);
      feed.update((photos) =>
        leaves(op)
          ? photos.filter((p) => !set.has(p.id))
          : photos.map((p) => {
              if (!set.has(p.id)) return p;
              if (op.action === "favorite" || op.action === "unfavorite") return { ...p, favorite: op.action === "favorite" };
              if (op.action === "tag") return { ...p, tags: [...new Set([...p.tags, op.tag.toLowerCase()])] };
              return p;
            }),
      );
      setSelected(new Set());
      setAsk(null);
      recount();
      if (done) setToast(done);
    });

  const trash = (ids: string[]) =>
    apply(ids, { action: "trash" }, {
      text: `${plural(ids.length, "item")} moved to trash`,
      undo: () => void apply(ids, { action: "restore" }).then(refresh),
    });

  // ---- Lightbox ----

  const index = feed.photos.findIndex((p) => p.id === openId);
  // A photo opened from a bookmark may not be on a loaded page.
  const lone = useResource<Photo>(openId && feed.loaded && index < 0 ? `/api/photos/${openId}` : null, version + counts);
  const photo = feed.photos[index] ?? lone;
  const [showDetails, setShowDetails] = useState(false);

  const show = (id: string, replace: boolean) => {
    const next = new URL(location.href);
    next.searchParams.set("photo", id);
    navigate(next, replace);
  };
  const close = () => {
    if (history.state?.inApp) return history.back();
    const next = new URL(location.href);
    next.searchParams.delete("photo");
    navigate(next, true);
  };
  useEffect(() => {
    if (index >= 0 && index > feed.photos.length - 10) feed.loadMore();
  }, [index, feed]);

  // Leaving one field often saves it just as the next one changes. Edits therefore show at once and are sent one at
  // a time, so a slow reply to an older edit can never undo a newer one.
  const saving = useRef<Promise<void>>(Promise.resolve());
  const save = (id: string, patch: { description?: string; takenAt?: string; tags?: string[] }) => {
    feed.update((photos) => {
      const next = photos.map((p) => (p.id === id ? { ...p, ...patch } : p));
      return patch.takenAt ? next.sort((a, b) => (a.takenAt < b.takenAt ? 1 : a.takenAt > b.takenAt ? -1 : 0)) : next;
    });
    saving.current = saving.current.then(async () => {
      try {
        await send("PATCH", `/api/photos/${id}`, patch);
        recount();
      } catch (err) {
        setToast({ text: `Not saved: ${(err as Error).message}` });
        refresh();
      }
    });
  };

  // ---- Page-level actions ----

  const jump = (to: string | null) => {
    const next = new URL(location.href);
    if (to) next.searchParams.set("before", to);
    else next.searchParams.delete("before");
    navigate(next);
    window.scrollTo(0, 0);
  };

  const search = (value: string) => {
    const next = new URL(hasPhotos ? url.pathname : "/", location.origin);
    if (value) next.searchParams.set("q", value);
    navigate(next, Boolean(q));
  };

  const drop = (e: DragEvent) => {
    e.preventDefault();
    setDragging(false);
    void attempt(async () => uploads.add(await filesFromDrop(e.dataTransfer), albumId));
  };

  const title =
    view.kind === "album" ? (album?.title ?? "Album")
    : view.kind === "tag" ? view.value
    : { all: "Library", favorites: "Favorites", videos: "Videos", trash: "Trash", albums: "Albums", account: "Account" }[view.kind];
  useEffect(() => {
    document.title = view.kind === "all" ? "Photoflare" : `${title} · Photoflare`;
  }, [title, view.kind]);

  const ids = [...selected];
  const total = months?.reduce((n, m) => n + m.count, 0);
  const inTrash = view.kind === "trash";
  const allFavorite = ids.length > 0 && feed.photos.every((p) => !selected.has(p.id) || p.favorite);

  return (
    <div
      className="app"
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes("Files")) return;
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node | null) && setDragging(false)}
      onDrop={drop}
    >
      <nav className="sidebar" aria-label="Library">
        <NavItem to="/" icon="library" label="Library" count={summary?.photos} current={view.kind === "all"} />
        <NavItem to="/favorites" icon="heart" label="Favorites" count={summary?.favorites} current={view.kind === "favorites"} />
        <NavItem to="/videos" icon="video" label="Videos" count={summary?.videos} current={view.kind === "videos"} />
        <NavItem to="/albums" icon="album" label="Albums" count={albums?.length} current={view.kind === "albums"} />
        <NavItem to="/trash" icon="trash" label="Trash" count={summary?.trash} current={inTrash} />
        <div className="sidebar-more">
          {albums && albums.length > 0 && (
            <section>
              <h2>Albums</h2>
              {albums.map((a) => (
                <Link key={a.id} to={`/albums/${a.id}`} className="nav-sub" current={albumId === a.id}>{a.title}</Link>
              ))}
            </section>
          )}
          {summary && summary.tags.length > 0 && (
            <section>
              <h2>Tags</h2>
              {summary.tags.slice(0, 20).map((t) => (
                <Link key={t.tag} to={`/tags/${encodeURIComponent(t.tag)}`} className="nav-sub" current={view.kind === "tag" && view.value === t.tag}>{t.tag}</Link>
              ))}
            </section>
          )}
          <footer>
            {summary && <span>{formatBytes(summary.bytes)} stored</span>}
          </footer>
        </div>
      </nav>

      <main>
        <div className="toolbar">
          <SearchBox key={url.pathname} value={q} onSearch={search} />
          <UploadButton onFiles={(files) => uploads.add(files, albumId)} />
          <Link to="/account" className="icon-button" label={`Account: ${user.name}`} current={view.kind === "account"}><Icon name="person" /></Link>
        </div>

        <header className="page-head">
          <h1>{title}</h1>
          {hasPhotos && total !== undefined && <p>{plural(total, q ? "match" : "item", q ? "matches" : "items")}</p>}
          <div className="page-actions">
            {view.kind === "albums" && <button type="button" className="button" onClick={() => setAsk({ type: "album-new" })}>New album</button>}
            {album && (
              <>
                <button type="button" className="button" onClick={() => setAsk({ type: "share" })}>
                  <Icon name="link" /> {album.shareToken ? "Shared" : "Share"}
                </button>
                <button type="button" className="button" onClick={() => setAsk({ type: "album-rename" })}>Rename</button>
                <button type="button" className="button" onClick={() => setAsk({ type: "album-delete" })}>Delete album</button>
              </>
            )}
          </div>
        </header>
        {inTrash && feed.photos.length > 0 && <p className="hint">Items are deleted for good {TRASH_DAYS} days after you trash them.</p>}
        {before && (
          <p className="hint">
            Starting from {formatMonth(prevMonth(before))}. <button type="button" className="text-button" onClick={() => jump(null)}>Back to newest</button>
          </p>
        )}

        {view.kind === "account" ? (
          <Account user={user} onUserChange={onUserChange} onSignOut={onSignOut} />
        ) : view.kind === "albums" ? (
          albums && (albums.length ? <AlbumList albums={albums} /> : <Empty text={EMPTY_TEXT.albums} />)
        ) : feed.error && feed.photos.length === 0 ? (
          <div className="empty">
            <h2>Your photos didn’t load</h2>
            <p>{feed.error}</p>
            <button type="button" className="button" onClick={refresh}>Try again</button>
          </div>
        ) : feed.loaded && feed.photos.length === 0 ? (
          <Empty text={q ? [`Nothing matches “${q}”`, "Search looks at file names, descriptions, tags, cameras and dates like 2024-05."] : EMPTY_TEXT[view.kind]} />
        ) : (
          <Grid
            photos={feed.photos}
            src={(id) => mediaUrl(id, "thumb")}
            onOpen={(id) => show(id, false)}
            selected={selected}
            onSelect={(changed, on) =>
              setSelected((s) => {
                const next = new Set(s);
                for (const id of changed) on ? next.add(id) : next.delete(id);
                return next;
              })
            }
            hasMore={feed.hasMore && !feed.error}
            loadMore={feed.loadMore}
          />
        )}
        {feed.error && feed.photos.length > 0 && (
          <p className="hint">
            {feed.error} <button type="button" className="text-button" onClick={feed.retry}>Try again</button>
          </p>
        )}
      </main>

      {months && months.length > 1 && hasPhotos && <Timeline months={months} before={before} onJump={jump} />}

      {ids.length > 0 && !photo && (
        <div className="selection" role="toolbar" aria-label="Selected photos">
          <IconButton icon="close" label="Clear selection" onClick={() => setSelected(new Set())} />
          <strong>{ids.length} selected</strong>
          {inTrash ? (
            <>
              <IconButton icon="restore" label="Restore" onClick={() => void apply(ids, { action: "restore" }, { text: `${plural(ids.length, "item")} restored` })} />
              <IconButton icon="trash" label="Delete permanently" onClick={() => setAsk({ type: "destroy", ids })} />
            </>
          ) : (
            <>
              <IconButton icon="heart" filled={allFavorite} label={allFavorite ? "Remove from favorites" : "Add to favorites"} onClick={() => void apply(ids, { action: allFavorite ? "unfavorite" : "favorite" })} />
              <IconButton icon="album" label="Add to album" onClick={() => setAsk({ type: "add-to-album", ids })} />
              <IconButton icon="tag" label="Add a tag" onClick={() => setAsk({ type: "tag", ids })} />
              {albumId && (
                <button type="button" className="text-button" onClick={() => void apply(ids, { action: "album-remove", albumId }, { text: `${plural(ids.length, "item")} removed from the album` })}>
                  Remove from album
                </button>
              )}
              <IconButton icon="trash" label="Move to trash" onClick={() => void trash(ids)} />
            </>
          )}
        </div>
      )}

      {photo && openId && (
        <Lightbox
          photo={photo}
          previous={index > 0 ? () => show(feed.photos[index - 1]!.id, true) : null}
          next={index >= 0 && index < feed.photos.length - 1 ? () => show(feed.photos[index + 1]!.id, true) : null}
          onClose={close}
          onKey={(key) => {
            if (key === "i") setShowDetails((s) => !s);
            else if (photo.deletedAt !== null) return;
            else if (key === "f") void apply([photo.id], { action: photo.favorite ? "unfavorite" : "favorite" });
            else if (key === "Delete") void trash([photo.id]);
          }}
          actions={
            <>
              {photo.deletedAt !== null ? (
                <IconButton icon="restore" label="Restore" onClick={() => void apply([photo.id], { action: "restore" }, { text: "Restored" })} />
              ) : (
                <>
                  <IconButton icon="heart" filled={photo.favorite} pressed={photo.favorite} label="Favorite (F)" onClick={() => void apply([photo.id], { action: photo.favorite ? "unfavorite" : "favorite" })} />
                  <IconButton icon="album" label="Add to album" onClick={() => setAsk({ type: "add-to-album", ids: [photo.id] })} />
                </>
              )}
              <a className="icon-button" href={`${mediaUrl(photo.id, "original")}?download`} download aria-label="Download original" title="Download original">
                <Icon name="download" />
              </a>
              <IconButton icon="info" pressed={showDetails} label="Details (I)" onClick={() => setShowDetails((s) => !s)} />
              {photo.deletedAt === null ? (
                <IconButton icon="trash" label="Move to trash (Delete)" onClick={() => void trash([photo.id])} />
              ) : (
                <IconButton icon="trash" label="Delete permanently" onClick={() => setAsk({ type: "destroy", ids: [photo.id] })} />
              )}
            </>
          }
          side={showDetails && <Details key={photo.id} photo={photo} allTags={summary?.tags.map((t) => t.tag) ?? []} onSave={(patch) => save(photo.id, patch)} />}
        >
          <OwnerMedia key={photo.id} photo={photo} />
        </Lightbox>
      )}

      {dragging && <div className="drop">Drop to add to {album ? album.title : "your library"}</div>}
      <UploadPanel uploads={uploads} />
      {toast && (
        <div className="toast" role="status">
          {toast.text}
          {toast.undo && (
            <button type="button" className="text-button" onClick={() => { toast.undo!(); setToast(null); }}>Undo</button>
          )}
        </div>
      )}

      {ask && (
        <Asking
          ask={ask}
          album={album}
          albums={albums ?? []}
          tags={summary?.tags.map((t) => t.tag) ?? []}
          onClose={() => setAsk(null)}
          apply={apply}
          attempt={attempt}
          recount={recount}
        />
      )}
    </div>
  );
}

const prevMonth = (before: string) => {
  const [y = 0, m = 0] = before.split("-").map(Number);
  return m <= 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
};

function Asking({ ask, album, albums, tags, onClose, apply, attempt, recount }: {
  ask: Ask; album?: Album; albums: Album[]; tags: string[]; onClose: () => void;
  apply: (ids: string[], op: BulkAction, done?: Toast) => Promise<void>;
  attempt: (run: () => Promise<void>) => Promise<void>;
  recount: () => void;
}) {
  const [naming, setNaming] = useState(false);
  const change = (run: () => Promise<unknown>) =>
    void attempt(async () => {
      await run();
      recount();
      onClose();
    });
  const create = (title: string) => send<Album>("POST", "/api/albums", { title });

  switch (ask.type) {
    case "album-new":
      return <TextDialog title="New album" label="Name" submit="Create" onClose={onClose} onSubmit={(title) => change(async () => navigate(`/albums/${(await create(title)).id}`))} />;
    case "album-rename":
      return album ? <TextDialog title="Rename album" label="Name" initial={album.title} submit="Rename" onClose={onClose} onSubmit={(title) => change(() => send("PATCH", `/api/albums/${album.id}`, { title }))} /> : null;
    case "album-delete":
      return album ? (
        <ConfirmDialog
          title={`Delete “${album.title}”?`}
          body={`The photos stay in your library.${album.shareToken ? " Its share link will stop working." : ""}`}
          confirm="Delete album"
          onClose={onClose}
          onConfirm={() => change(async () => { await send("DELETE", `/api/albums/${album.id}`); navigate("/albums", true); })}
        />
      ) : null;
    case "share":
      return album ? <ShareDialog album={album} onClose={onClose} attempt={attempt} recount={recount} /> : null;
    case "tag":
      return <TextDialog title={`Add a tag to ${plural(ask.ids.length, "item")}`} label="Tag" submit="Add tag" maxLength={50} suggestions={tags} onClose={onClose} onSubmit={(tag) => void apply(ask.ids, { action: "tag", tag })} />;
    case "destroy":
      return (
        <ConfirmDialog
          title={`Delete ${plural(ask.ids.length, "item")} permanently?`}
          body="The original files will be erased from storage. This can’t be undone."
          confirm="Delete permanently"
          onClose={onClose}
          onConfirm={() => void apply(ask.ids, { action: "delete" }, { text: "Deleted permanently" })}
        />
      );
    case "add-to-album": {
      const add = (target: Album) =>
        apply(ask.ids, { action: "album-add", albumId: target.id }, { text: `${plural(ask.ids.length, "item")} added to ${target.title}` });
      if (naming || albums.length === 0) {
        return <TextDialog title="Add to a new album" label="Name" submit="Create and add" onClose={onClose} onSubmit={(title) => void attempt(async () => add(await create(title)))} />;
      }
      return (
        <Dialog title="Add to album" onClose={onClose}>
          <ul className="picker">
            {albums.map((a) => (
              <li key={a.id}>
                <button type="button" onClick={() => void add(a)}>{a.title} <span>{a.count}</span></button>
              </li>
            ))}
          </ul>
          <div className="dialog-actions">
            <button type="button" className="button" onClick={onClose}>Cancel</button>
            <button type="button" className="button primary" onClick={() => setNaming(true)}>New album</button>
          </div>
        </Dialog>
      );
    }
  }
}

function ShareDialog({ album, onClose, attempt, recount }: {
  album: Album; onClose: () => void; attempt: (run: () => Promise<void>) => Promise<void>; recount: () => void;
}) {
  const setShared = (shared: boolean) =>
    void attempt(async () => {
      await send("PATCH", `/api/albums/${album.id}`, { shared });
      recount();
    });
  const title = `Share “${album.title}”`;
  const body =
    "Anyone with the link can look at this album without signing in. They get resized copies without location or camera data, and a still frame in place of each video.";
  if (album.shareToken) {
    return (
      <CopyDialog
        title={title}
        body={body}
        value={`${location.origin}/s/${album.shareToken}`}
        onClose={onClose}
        secondary={<button type="button" className="button" onClick={() => setShared(false)}>Stop sharing</button>}
      />
    );
  }
  return (
    <Dialog title={title} onClose={onClose}>
      <p>{body}</p>
      <div className="dialog-actions">
        <button type="button" className="button" onClick={onClose}>Cancel</button>
        <button type="button" className="button primary" onClick={() => setShared(true)}>Create link</button>
      </div>
    </Dialog>
  );
}

const NavItem = ({ to, icon, label, count, current }: { to: string; icon: IconName; label: string; count?: number; current: boolean }) => (
  <Link to={to} className="nav-item" current={current}>
    <Icon name={icon} />
    <span>{label}</span>
    {count ? <small>{count.toLocaleString()}</small> : null}
  </Link>
);

const Empty = ({ text: [title, body] }: { text: [string, string] | string[] }) => (
  <div className="empty">
    <h2>{title}</h2>
    <p>{body}</p>
  </div>
);

const AlbumList = ({ albums }: { albums: Album[] }) => (
  <ul className="albums">
    {albums.map((a) => (
      <li key={a.id}>
        <Link to={`/albums/${a.id}`}>
          <div className="cover">{a.coverId && <img src={mediaUrl(a.coverId, "thumb")} alt="" loading="lazy" />}</div>
          <strong>{a.title}</strong>
          <span>{plural(a.count, "item")}{a.shareToken && " · Shared"}</span>
        </Link>
      </li>
    ))}
  </ul>
);

function SearchBox({ value, onSearch }: { value: string; onSearch: (value: string) => void }) {
  const [text, setText] = useState(value);
  const latest = useRef(onSearch);
  latest.current = onSearch;
  useEffect(() => {
    if (text.trim() === value) return;
    const timer = setTimeout(() => latest.current(text.trim()), 300);
    return () => clearTimeout(timer);
  }, [text, value]);
  return (
    <label className="search">
      <Icon name="search" />
      <input type="search" placeholder="Search names, tags, cameras, dates" aria-label="Search" value={text} onChange={(e) => setText(e.target.value)} />
    </label>
  );
}

function UploadButton({ onFiles }: { onFiles: (files: File[]) => void }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <input
        ref={input}
        type="file"
        multiple
        hidden
        accept={ACCEPT}
        onChange={(e) => {
          onFiles([...(e.target.files ?? [])]);
          e.target.value = "";
        }}
      />
      <button type="button" className="button primary" onClick={() => input.current?.click()}>
        <Icon name="upload" /> Upload
      </button>
    </>
  );
}
