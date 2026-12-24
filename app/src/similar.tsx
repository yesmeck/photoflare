// Photos that look alike, for someone to go through. Nothing is removed unless they select it and press the button.
import { effect, host, Image, List, signal, Text, View, type JSX } from "nsh";
import { Button as Press } from "nsh/base";
import { Device } from "photoflare-native";

import { MAX_FINGERPRINTS, type Fingerprint, type Photo, type PhotoGroup, type Unchecked } from "../../src/shared";
import { connection, mediaUrl, request, send } from "./api";
import { formatBytes, plural } from "./format";
import { LoadFailed } from "./grid";
import type { Library } from "./library";
import { isWeb } from "./route";
import { Button, EDGE_GAP, Empty, Hint, Icon, TextButton, toast } from "./ui";

const GAP = 12;

export function SimilarPhotos(props: { lib: Library; width: number; bottom: number; header: JSX.Element }) {
  const { lib } = props;
  const { similar } = lib;
  const columns = () => Math.max(2, Math.floor((props.width + GAP) / 212));
  const size = () => Math.floor((props.width - (columns() - 1) * GAP) / columns());
  return (
    <List
      testID="similar"
      each={similar.photos()}
      estimatedItemSize={size() + 120}
      onLoadMore={() => similar.loadMore()}
      loadMoreThreshold={2}
      header={
        <View class="gap-2 pb-2">
          {props.header}
          <Hint>Resized, recompressed and lightly edited copies, and shots that look the same. Nothing is removed unless you choose it.</Hint>
          <CheckOlder lib={lib} />
        </View>
      }
      empty={
        <>
          <If when={similar.error()}>
            <Empty title="Your photos didn’t load" body={similar.error()}><Button label="Try again" onPress={lib.refresh} /></Empty>
          </If>
          <If when={!similar.error() && similar.loaded()}>
            <Empty title="Nothing to go through" body="When photos look alike, they show up here side by side." />
          </If>
        </>
      }
      footer={
        <If when={similar.error() && similar.photos().length > 0}>
          <LoadFailed error={similar.error()} onRetry={similar.retry} />
        </If>
      }
      contentStyle={{ paddingBottom: props.bottom, paddingRight: EDGE_GAP }}
      style={{ flex: 1, marginRight: -EDGE_GAP }}
    >
      {(group) => <Group lib={lib} group={group()} size={size()} />}
    </List>
  );
}

function Group(props: { lib: Library; group: PhotoGroup; size: number }) {
  const { lib } = props;
  const others = () => props.group.photos.slice(1).map((p) => p.id);
  const toggle = (id: string) => {
    const next = new Set(lib.selected());
    if (!next.delete(id)) next.add(id);
    lib.selected.set(next);
  };
  return (
    <View testID="similar-group" class="gap-2 border-t border-border py-4">
      <View class="flex-row flex-wrap items-center gap-x-4 gap-y-1">
        <Text role="header" class="text-[15px] font-semibold text-foreground">{plural(props.group.count, "similar photo")}</Text>
        <TextButton label="Select smaller" onPress={() => lib.selected.set(new Set([...lib.selected(), ...others()]))} />
        <TextButton label="Keep all" onPress={() => void lib.keepGroup(props.group)} />
      </View>
      <View class="flex-row flex-wrap" style={{ gap: GAP }}>
        <Each of={props.group.photos} key={(p) => p.id}>
          {(photo, i) => (
            <Copy photo={photo()} largest={i() === 0} size={props.size} selected={lib.selected().has(photo().id)} onOpen={() => lib.show(photo().id)} onSelect={() => toggle(photo().id)} />
          )}
        </Each>
      </View>
      <If when={props.group.count > props.group.photos.length}>
        <Hint>{`and ${props.group.count - props.group.photos.length} more, shown once these are fewer`}</Hint>
      </If>
    </View>
  );
}

/** Uncropped and with its numbers, since that is what tells copies apart. The check is always there: a phone can't hover. */
function Copy(props: { photo: Photo; largest: boolean; size: number; selected: boolean; onOpen: () => void; onSelect: () => void }) {
  return (
    <View style={{ width: props.size }}>
      <View class={`overflow-hidden rounded-md border-2 bg-muted ${props.selected ? "border-primary" : "border-transparent"}`} style={{ width: props.size, height: props.size }}>
        <Press accessibilityLabel={`Open ${props.photo.filename}`} onPress={props.onOpen} class="absolute inset-0 active:opacity-80 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring">
          <Image src={mediaUrl(props.photo.id, "thumb")} class="h-full w-full object-contain" />
        </Press>
        <View
          role="checkbox"
          accessibilityLabel={`Select ${props.photo.filename}`}
          accessibilityState={{ checked: props.selected }}
          onPress={props.onSelect}
          hitSlop={8}
          class={`absolute left-1.5 top-1.5 h-7 w-7 items-center justify-center rounded-full border-2 ${props.selected ? "border-primary bg-primary" : "border-white bg-black/35"}`}
        >
          <If when={props.selected}><Icon name="check" size={16} tone="primary-foreground" /></If>
        </View>
        <If when={props.largest}>
          <View class="pointer-events-none absolute bottom-1.5 left-1.5 rounded bg-black/60 px-1.5 py-0.5">
            <Text class="text-[12px] text-stage-foreground">Largest</Text>
          </View>
        </If>
        <If when={props.photo.favorite}>
          <View class="pointer-events-none absolute bottom-1.5 right-1.5 rounded bg-black/50 p-1">
            <Icon name="heart" filled size={14} tone="stage-foreground" />
          </View>
        </If>
      </View>
      <Text class="mt-1.5 text-[14px] text-foreground" style={{ numberOfLines: 1 }}>{props.photo.filename}</Text>
      <Text class="text-[13px] text-muted-foreground">{`${props.photo.width} × ${props.photo.height}, ${formatBytes(props.photo.size)}`}</Text>
    </View>
  );
}

// ---- Photos from before the app compared them ----

/** What an uploaded photo looks like; `null` when it is too plain to compare. */
async function look(id: string): Promise<string | null> {
  if (isWeb) return (await host.call("files.fingerprint", mediaUrl(id, "thumb"), { timeout: 0 })) as string | null;
  const to = connection()!;
  return (await Device.fingerprint(to.server, to.token, id)) || null;
}

/**
 * Looks at the thumbnail of every photo that wasn't compared yet, a few at a time. The server notes them as they are
 * done, so leaving the page loses nothing. One that fails is passed over and offered again the next time.
 */
export async function checkOlder(live: () => boolean, onEach: (checked: number, failed: number) => void): Promise<void> {
  for (let cursor: string | null = ""; cursor !== null && live(); ) {
    const page: Unchecked = await request<Unchecked>(`/api/similar/unchecked${cursor && `?cursor=${encodeURIComponent(cursor)}`}`);
    cursor = page.nextCursor;
    while (page.ids.length && live()) {
      const ids = page.ids.splice(0, MAX_FINGERPRINTS);
      const looks = await Promise.all(ids.map((id) => look(id).then((bits): Fingerprint => ({ id, bits }), () => null)));
      const fingerprints = looks.filter((f) => f !== null);
      if (fingerprints.length) await send("POST", "/api/similar/fingerprints", { fingerprints });
      onEach(ids.length, ids.length - fingerprints.length);
    }
  }
}

function CheckOlder(props: { lib: Library }) {
  const { lib } = props;
  const waiting = signal(0);
  const progress = signal<{ total: number; done: number; failed: number } | null>(null);
  let run = 0;
  const count = () => void request<Unchecked>("/api/similar/unchecked").then((page) => waiting.set(page.total ?? 0), () => {});
  effect(() => {
    count();
    return () => void run++;
  });
  const start = async () => {
    const mine = ++run;
    progress.set({ total: waiting(), done: 0, failed: 0 });
    try {
      await checkOlder(() => mine === run, (checked, failed) => {
        const now = progress();
        if (mine === run && now) progress.set({ ...now, done: now.done + checked, failed: now.failed + failed });
      });
    } catch (err) {
      if (mine === run) toast((err as Error).message);
    }
    if (mine === run) stop();
  };
  const stop = () => {
    run++;
    if (progress()?.failed) toast(`${plural(progress()!.failed, "photo")} couldn’t be checked`);
    progress.set(null);
    count();
    lib.refresh();
  };
  return (
    <If when={progress() || waiting() > 0}>
      <View class="flex-row flex-wrap items-center gap-x-3 gap-y-1">
        <If
          when={progress()}
          else={
            <>
              <View class="shrink"><Hint>{`${plural(waiting(), "photo")} not compared yet.`}</Hint></View>
              <Button testID="check-older" label="Compare now" onPress={() => void start()} />
            </>
          }
        >
          <Hint>{`Compared ${progress()?.done ?? 0} of ${progress()?.total ?? 0}. Keep this page open.`}</Hint>
          <TextButton label="Stop" onPress={stop} />
        </If>
      </View>
    </If>
  );
}
