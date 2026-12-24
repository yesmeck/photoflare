import { useEffect } from "react";
import type { SharedPhoto } from "../shared";
import { plural } from "./format";
import { Grid } from "./grid";
import { navigate, useFeed, useResource, useUrl } from "./hooks";
import { Lightbox, Picture } from "./lightbox";

/** What someone without the password sees when they open a share link. */
export function SharedAlbum({ token }: { token: string }) {
  const base = `/api/share/${encodeURIComponent(token)}`;
  const feed = useFeed<SharedPhoto>(base, 0);
  const album = useResource<{ title: string; count: number }>(base, 0);
  const url = useUrl();
  const openId = url.searchParams.get("photo");
  const index = feed.photos.findIndex((p) => p.id === openId);
  const photo = feed.photos[index];
  const src = (id: string, variant: string) => `${base}/media/${id}/${variant}`;
  const show = (id: string | undefined, replace: boolean) => navigate(id ? `?photo=${id}` : url.pathname, replace);

  useEffect(() => {
    if (album) document.title = album.title;
  }, [album]);

  if (feed.error && feed.photos.length === 0) {
    return (
      <main className="empty">
        <h1>This link doesn’t work</h1>
        <p>The album may no longer be shared. Ask the person who sent it for a new link.</p>
      </main>
    );
  }
  return (
    <main className="shared">
      <header className="page-head">
        <h1>{album?.title ?? " "}</h1>
        {album && <p>{plural(album.count, "item")}</p>}
      </header>
      {feed.loaded && feed.photos.length === 0 && <p className="hint">There’s nothing in this album yet.</p>}
      <Grid photos={feed.photos} src={(id) => src(id, "thumb")} onOpen={(id) => show(id, false)} hasMore={feed.hasMore && !feed.error} loadMore={feed.loadMore} />
      {feed.error && <p className="hint">{feed.error} <button type="button" className="text-button" onClick={feed.retry}>Try again</button></p>}
      {photo && (
        <Lightbox
          photo={photo}
          previous={index > 0 ? () => show(feed.photos[index - 1]!.id, true) : null}
          next={index < feed.photos.length - 1 ? () => show(feed.photos[index + 1]!.id, true) : null}
          onClose={() => (history.state?.inApp ? history.back() : show(undefined, true))}
        >
          <Picture key={photo.id} thumb={src(photo.id, "thumb")} full={src(photo.id, "preview")} alt={photo.description} />
          {(photo.description || photo.kind === "video") && (
            <p className="caption">{[photo.description, photo.kind === "video" && "Still from a video"].filter(Boolean).join(" · ")}</p>
          )}
        </Lightbox>
      )}
    </main>
  );
}
