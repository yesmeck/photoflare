import { signal, Text, View } from "nsh";
import { Head } from "nsh/web";

import type { SharedPhoto } from "../../src/shared";
import { createFeed, createResource } from "./feed";
import { formatDay, plural } from "./format";
import { Grid, LoadFailed } from "./grid";
import { back, canGoBack, go, route, withQuery } from "./route";
import { Empty, Hint, Title } from "./ui";
import { Viewer } from "./viewer";

/** What someone without an account sees when they open a share link. */
export function SharedAlbum(props: { token: string }) {
  const base = `/api/share/${encodeURIComponent(props.token)}`;
  const feed = createFeed<SharedPhoto>(() => base);
  const album = createResource<{ title: string; count: number }>(() => base, () => 0);
  const width = signal(0);
  const photo = () => feed.photos().find((p) => p.id === route().searchParams.get("photo"));
  const src = (id: string, variant: string) => `${base}/media/${id}/${variant}`;
  const show = (id: string, replace: boolean) => go(withQuery({ photo: id }), { replace });
  return (
    <View class="flex-1 bg-background">
      <Head title={album()?.title ?? "Photoflare"} />
      <If
        when={!(feed.error() && !feed.photos().length)}
        else={<Empty title="This link doesn’t work" body="The album may no longer be shared. Ask the person who sent it for a new link." />}
      >
        <View class="flex-1 px-4" onLayout={(e) => width.set(e.bounds.size.width - 32)}>
          <Grid
            photos={feed.photos()}
            width={width()}
            bottom={40}
            src={(id) => src(id, "thumb")}
            onOpen={(id) => show(id, false)}
            loadMore={feed.loadMore}
            header={
              <View class="flex-row flex-wrap items-baseline gap-x-3.5 pt-8">
                <Title>{album()?.title ?? " "}</Title>
                <If when={album()}><Hint>{plural(album()!.count, "item")}</Hint></If>
              </View>
            }
            empty={<If when={feed.loaded()}><View class="pt-4"><Hint>There’s nothing in this album yet.</Hint></View></If>}
            footer={<If when={feed.error()}><LoadFailed error={feed.error()} onRetry={feed.retry} /></If>}
          />
        </View>
      </If>
      <If when={photo()}>
        <Viewer
          photo={photo()!}
          photos={feed.photos()}
          onShow={(id) => show(id, true)}
          onClose={() => (canGoBack() ? back() : go(withQuery({ photo: null }), { replace: true }))}
          loadMore={feed.loadMore}
          source={(p) => ({ thumb: src(p.id, "thumb"), full: src(p.id, "preview"), label: p.description || `Photo from ${formatDay(p.takenAt)}` })}
          caption={[photo()?.description, photo()?.kind === "video" && "Still from a video"].filter(Boolean).join(" · ")}
        />
      </If>
    </View>
  );
}
