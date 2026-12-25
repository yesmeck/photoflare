// The signed-in app: a sidebar or tabs around whichever page the address names.
import { effect, host, Image, keymap, openUrl, safeArea, Scroll, signal, Text, untracked, View, type JSX } from "nsh";
import { Button as Press, Input } from "nsh/base";
import { Head } from "nsh/web";

import { TRASH_DAYS, type Album, type User } from "../../src/shared";
import { Account, pageOrigin } from "./account";
import { mediaUrl } from "./api";
import { Backup } from "./backup";
import { AlbumPeoplePage } from "./contributors";
import { DatesToCheck } from "./dates";
import { device, followDevice, pending, startDevice } from "./device";
import { formatBytes, formatDayOfYear, formatMonth, nextMonth, photoOf, plural, yearsAgo } from "./format";
import { Grid, LoadFailed, Timeline } from "./grid";
import { Import } from "./import";
import { createLibrary, type Library, type View as Page } from "./library";
import { PhotoMap } from "./map";
import { back, canGoBack, go, isWeb, onBackButton, route, withQuery } from "./route";
import { SimilarPhotos } from "./similar";
import { askChoice, askConfirm, Button, Empty, Hint, Icon, IconButton, isWide, showLink, TextButton, Title, type IconName } from "./ui";
import { canUpload, createUploads, UploadPanel, type Uploads } from "./uploads";
import { UpdateNotice } from "./updates";
import { Details, Viewer } from "./viewer";

const EMPTY_TEXT: Record<string, [string, string]> = {
  all: ["Your library is empty", canUpload ? "Drop photos, videos or whole folders here, or use Upload." : "Open Back up to add the photos on this device."],
  favorites: ["No favorites yet", "Open a photo and tap its heart to keep it here."],
  videos: ["No videos yet", "Videos you add show up here as well as in the library."],
  memories: ["Nothing from this day yet", "Photos taken on today’s date in earlier years show up here. Ones whose file doesn’t say when it was taken are left out."],
  place: ["Nothing here any more", "The photos taken here were moved or deleted."],
  trash: ["The trash is empty", `Deleted photos wait here for ${TRASH_DAYS} days before they’re gone for good.`],
  album: ["This album is empty", "Select some photos in the library and choose Add to album."],
  tag: ["Nothing has this tag", "Tags are added from a photo’s details."],
};
const TITLES: Record<string, string> = {
  all: "Library", favorites: "Favorites", videos: "Videos", trash: "Trash", albums: "Albums", account: "Account", backup: "Back up", memories: "On this day", map: "Map", similar: "Similar photos", import: "Import", dates: "Dates to check", place: "Taken here",
};

const prevMonth = (before: string) => {
  if (before === "0") return "";
  const [y = 0, m = 0] = before.split("-").map(Number);
  return m <= 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
};

export function Main(props: { user: User; onUserChange: () => void; onSignOut: () => void }) {
  const lib = createLibrary(props.user);
  const uploads = createUploads(lib.refresh, lib.albumId);
  void startDevice(lib.refresh);
  followDevice();
  const width = signal(0);
  const title = () => {
    const view = lib.view();
    return view.kind === "album" ? (lib.album()?.title ?? "Album") : view.kind === "people" ? "People" : view.kind === "tag" ? view.value : TITLES[view.kind]!;
  };
  const timeline = () => isWide() && lib.hasPhotos() && lib.view().kind !== "memories" && (lib.months()?.length ?? 0) > 1;
  const bottom = () => (isWide() ? 100 : 40) + (lib.selected().size ? 60 : 0);

  const busy = () => uploads.running() || device.running() !== null;

  onBackButton(() => {
    if (lib.selected().size) lib.selected.set(new Set());
    else if (canGoBack()) back();
    else return false;
    return true;
  });
  keymap.bind("escape", () => lib.selected.set(new Set()), { when: "notEditing" });

  return (
    <View
      class="flex-1 bg-background"
      onFileDragEnter={() => uploads.dragging.set(true)}
      onFileDragLeave={() => uploads.dragging.set(false)}
      onFileDrop={canUpload ? (e) => uploads.drop(e.uris) : undefined}
    >
      <Head title={lib.view().kind === "all" ? "Photoflare" : `${title()} · Photoflare`} />
      <View class="min-h-0 flex-1 flex-row" style={{ paddingTop: "env(safe-area-inset-top)", paddingLeft: "env(safe-area-inset-left)", paddingRight: "env(safe-area-inset-right)" }}>
        <If when={isWide()}><Sidebar lib={lib} /></If>
        <View class="min-w-0 flex-1 px-4" onLayout={(e) => width.set(e.bounds.size.width - 32)}>
          <Toolbar lib={lib} uploads={uploads} />
          <UpdateNotice busy={busy()} />
          <If when={lib.view().kind === "account"}>
            <PageHead lib={lib} title={title()} />
            <Account user={props.user} busy={busy()} bottom={bottom()} onUserChange={props.onUserChange} onSignOut={props.onSignOut} />
          </If>
          <If when={lib.view().kind === "albums"}>
            <Albums lib={lib} width={width()} bottom={bottom()} title={title()} />
          </If>
          <If when={lib.view().kind === "map"}>
            <PageHead lib={lib} title={title()} />
            <PhotoMap lib={lib} bottom={isWide() ? 16 : 12} />
          </If>
          <If when={lib.view().kind === "people"}>
            <AlbumPeoplePage lib={lib} bottom={bottom()} />
          </If>
          <If when={lib.view().kind === "similar"}>
            <SimilarPhotos lib={lib} width={width()} bottom={bottom()} header={<PageHead lib={lib} title={title()} />} />
          </If>
          <If when={lib.view().kind === "import"}>
            <PageHead lib={lib} title={title()} />
            <Import admin={props.user.isAdmin} bottom={bottom()} onImported={lib.refresh} />
          </If>
          <If when={lib.view().kind === "dates"}>
            <DatesToCheck bottom={bottom()} onChanged={lib.refresh} header={<PageHead lib={lib} title={title()} />} />
          </If>
          <If when={lib.view().kind === "backup"}>
            <PageHead lib={lib} title={title()} />
            <Backup width={width()} bottom={bottom()} />
          </If>
          <If when={lib.hasPhotos()}>
            <Grid
              photos={lib.feed.photos()}
              width={width()}
              bottom={bottom()}
              src={(id) => mediaUrl(id, "thumb")}
              onOpen={(id) => lib.show(id)}
              selected={lib.selected()}
              onSelect={(ids, on) => {
                const next = new Set(lib.selected());
                for (const id of ids) on ? next.add(id) : next.delete(id);
                lib.selected.set(next);
              }}
              loadMore={lib.feed.loadMore}
              header={<PageHead lib={lib} title={title()} />}
              empty={<NoPhotos lib={lib} />}
              dayLabel={lib.view().kind === "memories" ? (takenAt) => `${yearsAgo(lib.today(), takenAt)} · ${takenAt.slice(0, 4)}` : undefined}
              footer={
                <If when={lib.feed.error() && lib.feed.photos().length > 0}>
                  <LoadFailed error={lib.feed.error()} onRetry={lib.feed.retry} />
                </If>
              }
            />
          </If>
        </View>
        <If when={timeline()}>
          <Timeline months={lib.months()!} before={lib.before()} onJump={(before) => go(withQuery({ before }))} />
        </If>
      </View>
      <If when={!isWide()}><Tabs lib={lib} /></If>
      <Selection lib={lib} />
      <UploadPanel uploads={uploads} />
      <OpenPhoto lib={lib} />
      <If when={uploads.dragging()}>
        <View class="pointer-events-none absolute inset-3 items-center justify-center rounded-xl border-2 border-dashed border-primary bg-background/90" style={{ zIndex: 30 }}>
          <Text class="text-xl font-semibold text-foreground">{`Drop to add to ${lib.album()?.title ?? "your library"}`}</Text>
        </View>
      </If>
    </View>
  );
}

// ---- Getting around ----

const PLACES: { to: string; kind: Page["kind"]; icon: IconName; label: string }[] = [
  { to: "/", kind: "all", icon: "library", label: "Library" },
  { to: "/favorites", kind: "favorites", icon: "heart", label: "Favorites" },
  { to: "/videos", kind: "videos", icon: "video", label: "Videos" },
  { to: "/memories", kind: "memories", icon: "clock", label: "Memories" },
  { to: "/map", kind: "map", icon: "pin", label: "Map" },
  { to: "/albums", kind: "albums", icon: "album", label: "Albums" },
  { to: "/similar", kind: "similar", icon: "copies", label: "Similar photos" },
  { to: "/trash", kind: "trash", icon: "trash", label: "Trash" },
];

function Sidebar(props: { lib: Library }) {
  const { view, summary, similarCount, memories, albums, albumId } = props.lib;
  const count = (kind: Page["kind"]) => {
    const s = summary();
    const n = kind === "all" ? s?.photos : kind === "favorites" ? s?.favorites : kind === "videos" ? s?.videos : kind === "trash" ? s?.trash : kind === "memories" ? memories()?.reduce((sum, m) => sum + m.count, 0) : kind === "similar" ? similarCount()?.count : kind === "albums" ? albums()?.length : undefined;
    return n ? n.toLocaleString() : "";
  };
  const tag = () => {
    const v = view();
    return v.kind === "tag" ? v.value : null;
  };
  return (
    <View role="navigation" class="w-[216px] flex-none pt-4">
      <Scroll class="flex-1" scrollbar={false}>
        <View class="gap-0.5 px-2.5 pb-4">
          <Each of={PLACES}>
            {(p) => <Place icon={p().icon} label={p().label} note={count(p().kind)} current={view().kind === p().kind || (p().kind === "map" && view().kind === "place")} onPress={() => go(p().to)} />}
          </Each>
          <If when={!isWeb}>
            <Place icon="device" label="Back up" note={pending().length ? pending().length.toLocaleString() : ""} current={view().kind === "backup"} onPress={() => go("/backup")} />
          </If>
          <If when={albums()?.length}>
            <SideLabel>Albums</SideLabel>
            <Each of={albums()} key={(a) => a.id}>
              {(a) => <Place label={a().title} current={albumId() === a().id} onPress={() => go(`/albums/${a().id}`)} />}
            </Each>
          </If>
          <If when={summary()?.tags.length}>
            <SideLabel>Tags</SideLabel>
            <Each of={summary()?.tags.slice(0, 20)} key={(t) => t.tag}>
              {(t) => <Place label={t().tag} current={tag() === t().tag} onPress={() => go(`/tags/${encodeURIComponent(t().tag)}`)} />}
            </Each>
          </If>
        </View>
      </Scroll>
      <Text class="px-5 py-3 text-[13px] text-muted-foreground">{summary() ? `${formatBytes(summary()!.bytes)} stored` : ""}</Text>
    </View>
  );
}

const SideLabel = (props: { children: string }) => <Text class="px-2.5 pb-1 pt-4 text-[13px] text-muted-foreground">{props.children}</Text>;

function Place(props: { icon?: IconName; label: string; note?: string; current: boolean; onPress: () => void }) {
  return (
    <Press
      role="link"
      testID={`place-${props.label}`}
      accessibilityLabel={props.label}
      selected={props.current}
      onPress={props.onPress}
      class={`flex-row items-center gap-2.5 rounded-lg px-2.5 hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring ${props.icon ? "h-10" : "h-8"} ${props.current ? "bg-muted" : ""}`}
    >
      <If when={props.icon}><Icon name={props.icon!} tone={props.current ? "primary" : "foreground"} /></If>
      <Text class={`flex-1 text-[15px] text-foreground ${props.current ? "font-semibold" : ""}`} style={{ numberOfLines: 1 }}>{props.label}</Text>
      <Text class="text-[13px] text-muted-foreground">{props.note ?? ""}</Text>
    </Press>
  );
}

/** Narrow windows: favorites, videos, memories, the map, similar photos, tags and the trash are on the Albums page. */
function Tabs(props: { lib: Library }) {
  const tabs: { to: string; kinds: Page["kind"][]; icon: IconName; label: string }[] = [
    { to: "/", kinds: ["all"], icon: "library", label: "Library" },
    { to: "/albums", kinds: ["albums", "album", "people", "favorites", "videos", "memories", "map", "place", "similar", "tag", "trash"], icon: "album", label: "Albums" },
    ...(isWeb ? [] : [{ to: "/backup", kinds: ["backup"] as Page["kind"][], icon: "device" as const, label: "Back up" }]),
    { to: "/account", kinds: ["account", "import", "dates"], icon: "person", label: "Account" },
  ];
  return (
    <View role="tablist" class="flex-row border-t border-border bg-card" style={{ paddingBottom: "env(safe-area-inset-bottom)" }}>
      <Each of={tabs}>
        {(tab) => {
          const current = () => tab().kinds.includes(props.lib.view().kind);
          return (
            <Press role="tab" testID={`tab-${tab().label}`} accessibilityLabel={tab().label} selected={current()} onPress={() => go(tab().to)} class="h-14 flex-1 items-center justify-center gap-0.5 active:opacity-70">
              <Icon name={tab().icon} size={22} tone={current() ? "primary" : "muted-foreground"} />
              <Text class={`text-[11px] ${current() ? "font-semibold text-foreground" : "text-muted-foreground"}`}>{tab().label}</Text>
            </Press>
          );
        }}
      </Each>
    </View>
  );
}

/** Whether photos are also found by what is in them. */
const byContent = (lib: Library) => typeof lib.summary()?.contentWaiting === "number";

function Toolbar(props: { lib: Library; uploads: Uploads }) {
  const { q, hasPhotos, view, user } = props.lib;
  const text = signal(q());
  let timer: ReturnType<typeof setTimeout> | undefined;
  effect(() => {
    // Moving to another page empties the box; the search's own address changes leave it as typed.
    const now = q();
    if (untracked(text).trim() !== now) text.set(now);
  });
  const search = () => {
    clearTimeout(timer);
    const value = text().trim();
    if (value === q()) return;
    const path = hasPhotos() ? route().pathname : "/";
    go(value ? `${path}?q=${encodeURIComponent(value)}` : path, { replace: Boolean(q()) });
  };
  return (
    <View class="flex-row items-center gap-2.5 py-3">
      <View class="h-10 min-w-0 max-w-[520px] flex-1 flex-row items-center gap-2 rounded-lg bg-muted px-3">
        <Icon name="search" tone="muted-foreground" />
        <Input
          testID="search"
          accessibilityLabel="Search"
          placeholder={!isWide() ? "Search" : byContent(props.lib) ? "Search what’s in photos, names, tags, dates" : "Search names, tags, cameras, dates"}
          value={text()}
          onChange={(e) => { text.set(e.value); clearTimeout(timer); timer = setTimeout(search, 300); }}
          onSubmit={search}
          autoCapitalize="none"
          returnKeyType="search"
          class="h-10 min-w-0 flex-1 text-[16px] text-foreground placeholder:text-muted-foreground"
        />
      </View>
      <If when={isWide()}><View class="flex-1" /></If>
      <If when={!isWide() && hasPhotos() && (props.lib.months()?.length ?? 0) > 1}>
        <IconButton icon="calendar" label="Jump to a month" onPress={() => void jump(props.lib)} />
      </If>
      <If when={canUpload}>
        <If when={isWide()} else={<IconButton icon="upload" label="Upload" onPress={() => void props.lib.attempt(props.uploads.pick)} />}>
          <Button testID="upload" primary icon="upload" label="Upload" onPress={() => void props.lib.attempt(props.uploads.pick)} />
        </If>
      </If>
      <If when={isWide()}>
        <IconButton icon="person" label={`Account: ${user.name}`} pressed={view().kind === "account"} onPress={() => go("/account")} />
      </If>
    </View>
  );
}

async function jump(lib: Library) {
  const months = lib.months() ?? [];
  const month = await askChoice({ title: "Jump to a month", choices: months.map((m) => ({ id: m.month || "none", label: formatMonth(m.month), note: String(m.count) })) });
  if (month) go(withQuery({ before: month === (months[0]?.month || "none") ? null : nextMonth(month === "none" ? "" : month) }));
}

function PageHead(props: { lib: Library; title: string }) {
  const { lib } = props;
  const total = () => lib.months()?.reduce((n, m) => n + m.count, 0);
  const share = (album: Album) => lib.attempt(() => shareAlbum(lib, album));
  return (
    <View class="pb-1.5 pt-3">
      <View class="flex-row flex-wrap items-center gap-x-3.5 gap-y-2">
        <If when={["place", "import", "dates"].includes(lib.view().kind) || (!isWide() && !["all", "albums", "account", "backup"].includes(lib.view().kind))}>
          <IconButton icon="left" label="Back" onPress={() => back(lib.view().kind === "place" ? "/map" : ["import", "dates"].includes(lib.view().kind) ? "/account" : "/albums")} class="-ml-3" />
        </If>
        <Title>{props.title}</Title>
        <If when={lib.hasPhotos() && total() !== undefined}>
          <Hint>{plural(total()!, lib.q() ? "match" : "item", lib.q() ? "matches" : "items")}</Hint>
        </If>
        <View class="flex-1" />
        <If when={lib.view().kind === "albums"}>
          <Button testID="new-album" label="New album" onPress={() => void lib.newAlbum()} />
        </If>
        <If when={lib.album()?.owner}>
          <View class="max-w-full flex-row flex-wrap gap-2">
            <Button testID="people" icon="person" label="People" onPress={() => go(`/albums/${lib.album()!.id}/people`)} />
            <Button label="Leave album" onPress={() => void lib.leaveAlbum(lib.album()!)} />
          </View>
        </If>
        <If when={lib.album()?.owner === null}>
          <View class="max-w-full flex-row flex-wrap gap-2">
            <Button icon="link" label={lib.album()?.shareToken ? "Shared" : "Share"} onPress={() => void share(lib.album()!)} />
            <Button testID="people" icon="person" label={lib.album()?.contributors ? `People (${lib.album()!.contributors})` : "People"} onPress={() => go(`/albums/${lib.album()!.id}/people`)} />
            <Button label="Rename" onPress={() => void lib.renameAlbum(lib.album()!)} />
            <Button label="Delete album" onPress={() => void lib.deleteAlbum(lib.album()!)} />
          </View>
        </If>
      </View>
      <If when={lib.view().kind === "memories"}>
        <Hint>{`Taken on ${formatDayOfYear(lib.today())} in earlier years.`}</Hint>
      </If>
      <If when={lib.view().kind === "all" && !lib.q() && !lib.before() && lib.memories()?.length}>
        <Memories lib={lib} />
      </If>
      <If when={lib.album()?.owner}>
        <View class="pt-2"><Hint>{`${lib.album()?.owner}’s album. You can add photos and remove the ones you added.${lib.album()?.viaLink ? " Anyone with its link can look at it." : ""}`}</Hint></View>
      </If>
      <If when={lib.view().kind === "trash" && lib.feed.photos().length > 0}>
        <Hint>{`Items are deleted for good ${TRASH_DAYS} days after you trash them.`}</Hint>
      </If>
      <If when={lib.q() && lib.summary()?.contentWaiting}>
        <Hint>{`${plural(lib.summary()!.contentWaiting!, "item")} can’t be found by content yet. The newest are looked at first.`}</Hint>
      </If>
      <If when={lib.before()}>
        <View class="flex-row flex-wrap items-center gap-2">
          <Hint>{prevMonth(lib.before()!) ? `Starting from ${formatMonth(prevMonth(lib.before()!))}.` : "Only photos without a date."}</Hint>
          <TextButton label="Back to newest" onPress={() => go(withQuery({ before: null }))} />
        </View>
      </If>
    </View>
  );
}

/** What the library opens with on days that have something to look back on. */
function Memories(props: { lib: Library }) {
  const { memories, today } = props.lib;
  return (
    <View class="gap-2 pt-3">
      <View class="flex-row items-center gap-3">
        <Text role="header" class="text-sm font-semibold text-foreground">On this day</Text>
        <TextButton label="See all" onPress={() => go("/memories")} />
      </View>
      <Scroll horizontal scrollbar={false} testID="memories">
        <View class="flex-row gap-2">
          <Each of={memories()} key={(m) => m.year}>
            {(m) => (
              <Press role="link" accessibilityLabel={`${yearsAgo(today(), m().year)}, ${plural(m().count, "item")}`} onPress={() => go("/memories")} class="h-[132px] w-[108px] overflow-hidden rounded-lg bg-muted active:opacity-80 focus-visible:outline-2 focus-visible:outline-ring">
                <Image src={mediaUrl(m().coverId, "thumb")} class="h-full w-full" />
                <View class="pointer-events-none absolute inset-x-0 bottom-0 bg-black/50 px-2 py-1.5">
                  <Text class="text-[13px] font-semibold text-stage-foreground">{yearsAgo(today(), m().year)}</Text>
                  <Text class="text-[12px] text-stage-foreground">{plural(m().count, "item")}</Text>
                </View>
              </Press>
            )}
          </Each>
        </View>
      </Scroll>
    </View>
  );
}

async function shareAlbum(lib: Library, album: Album) {
  const body =
    "Anyone with the link can look at this album without signing in. They get resized copies without location or camera data, and a still frame in place of each video.";
  let target = album;
  if (!target.shareToken) {
    if (!(await askConfirm({ title: `Share “${album.title}”`, body, confirm: "Create link" }))) return;
    target = await lib.setShared(album, true);
  }
  const answer = await showLink({ title: `Share “${album.title}”`, body, url: `${pageOrigin()}/s/${target.shareToken}`, other: "Stop sharing" });
  if (answer === "other") await lib.setShared(target, false);
}

function NoPhotos(props: { lib: Library }) {
  const { feed, q, view, refresh, albums, album } = props.lib;
  const gone = () => view().kind === "album" && albums() !== null && !album();
  const text = () =>
    gone() ? ["This album isn’t here", "It may have been deleted, or you’re no longer one of the people who add to it."] :
    (q() ? [`Nothing matches “${q()}”`, `Search looks at ${byContent(props.lib) ? "what’s in your photos (in English), " : ""}file names, descriptions, tags, cameras and dates like 2024-05.`] : EMPTY_TEXT[view().kind]!);
  return (
    <>
      <If when={feed.error()}>
        <Empty title="Your photos didn’t load" body={feed.error()}><Button label="Try again" onPress={refresh} /></Empty>
      </If>
      <If when={!feed.error() && feed.loaded()}>
        <Empty title={text()[0]!} body={text()[1]!}>
          <If when={!isWeb && !q() && view().kind === "all" && device.access() !== "unavailable"}>
            <Button label="Back up photos" onPress={() => go("/backup")} />
          </If>
        </Empty>
      </If>
    </>
  );
}

function Albums(props: { lib: Library; width: number; bottom: number; title: string }) {
  const { lib } = props;
  const columns = () => Math.max(2, Math.floor((props.width + 16) / 206));
  const size = () => (props.width - (columns() - 1) * 16) / columns();
  return (
    <Scroll class="-mr-4 flex-1" testID="albums">
      <View class="gap-5 pr-4" style={{ paddingBottom: props.bottom }}>
        <PageHead lib={lib} title={props.title} />
        <If when={!isWide()}>
          <View class="gap-0.5">
            <Each of={PLACES.filter((p) => p.kind !== "all" && p.kind !== "albums")}>
              {(p) => <Place icon={p().icon} label={p().label} current={false} onPress={() => go(p().to)} />}
            </Each>
          </View>
        </If>
        <If when={lib.albums()?.length === 0}>
          <Empty title="No albums yet" body="Make one to group photos or share them with a link." />
        </If>
        <View class="flex-row flex-wrap gap-x-4 gap-y-6">
          <Each of={lib.albums()} key={(a) => a.id}>
            {(a) => (
              <Press role="link" accessibilityLabel={a().title} onPress={() => go(`/albums/${a().id}`)} class="active:opacity-80" style={{ width: size() }}>
                <View class="overflow-hidden rounded-md bg-muted" style={{ width: size(), height: size() }}>
                  <If when={a().coverId}><Image src={mediaUrl(a().coverId!, "thumb")} class="h-full w-full" /></If>
                </View>
                <Text class="mt-2 text-[15px] font-semibold text-foreground" style={{ numberOfLines: 1 }}>{a().title}</Text>
                <Text class="text-[13px] text-muted-foreground">{`${plural(a().count, "item")}${a().owner !== null ? ` · ${a().owner}’s` : a().contributors ? ` · ${plural(a().contributors, "contributor")}` : ""}${a().viaLink ? " · Shared" : ""}`}</Text>
              </Press>
            )}
          </Each>
        </View>
        <If when={!isWide() && lib.summary()?.tags.length}>
          <View class="flex-row flex-wrap gap-2">
            <Each of={lib.summary()?.tags.slice(0, 20)} key={(t) => t.tag}>
              {(t) => (
                <Press accessibilityLabel={`Tag ${t().tag}`} onPress={() => go(`/tags/${encodeURIComponent(t().tag)}`)} class="rounded-full bg-muted px-3.5 py-2 active:opacity-70">
                  <Text class="text-[14px] text-foreground">{t().tag}</Text>
                </Press>
              )}
            </Each>
          </View>
        </If>
      </View>
    </Scroll>
  );
}

// ---- Selected photos and the open one ----

function Selection(props: { lib: Library }) {
  const { lib } = props;
  const ids = () => [...lib.selected()];
  const chosen = () => lib.photos().filter((p) => lib.selected().has(p.id));
  const own = () => chosen().every((p) => p.addedBy === null);
  const allFavorite = () => lib.photos().every((p) => !lib.selected().has(p.id) || p.favorite);
  return (
    <If when={lib.selected().size > 0 && !lib.photo()}>
      <View class="absolute inset-x-2 items-center" style={{ bottom: safeArea().bottom + (isWide() ? 20 : 66), zIndex: 9, pointerEvents: "box-none" }}>
        <View testID="selection" role="toolbar" accessibilityLabel="Selected photos" class="max-w-full flex-row flex-wrap items-center justify-center rounded-xl border border-border bg-card px-1.5 py-1 shadow-xl">
          <IconButton icon="close" label="Clear selection" onPress={() => lib.selected.set(new Set())} />
          <Text class="px-1 text-[15px] font-semibold text-card-foreground">{`${lib.selected().size} selected`}</Text>
          <If
            when={lib.view().kind === "trash"}
            else={
              <>
                <If when={own()}>
                  <IconButton icon="heart" filled={allFavorite()} label={allFavorite() ? "Remove from favorites" : "Add to favorites"} onPress={() => void lib.favorite(ids(), !allFavorite())} />
                  <IconButton icon="album" label="Add to album" onPress={() => void lib.addToAlbum(ids())} />
                  <IconButton icon="tag" label="Add a tag" onPress={() => void lib.tag(ids())} />
                </If>
                <If when={lib.albumId()}>
                  <If when={chosen().every(lib.canRemove)} else={<Hint>Includes photos others added</Hint>}>
                    <TextButton label="Remove from album" onPress={() => void lib.removeFromAlbum(ids(), lib.albumId()!)} />
                  </If>
                </If>
                <If when={own()}>
                  <IconButton icon="trash" label="Move to trash" onPress={() => void lib.trash(ids())} />
                </If>
              </>
            }
          >
            <IconButton icon="restore" label="Restore" onPress={() => void lib.restore(ids())} />
            <IconButton icon="trash" label="Delete permanently" onPress={() => void lib.destroy(ids())} />
          </If>
        </View>
      </View>
    </If>
  );
}

function OpenPhoto(props: { lib: Library }) {
  const { lib } = props;
  const details = signal(false);
  const photo = () => lib.photo()!;
  const trashed = () => photo().deletedAt !== null;
  const own = () => photo().addedBy === null;
  const download = () =>
    isWeb
      ? host.post("download", `${mediaUrl(photo().id, "original")}?download`)
      : void openUrl(`${pageOrigin()}/?photo=${photo().id}`);
  const removal = (): JSX.Element => (
    <If when={lib.canRemove(photo())}>
      <IconButton icon="remove" tone="stage-foreground" label="Remove from album" onPress={() => void lib.removeFromAlbum([photo().id], lib.albumId()!)} />
    </If>
  );
  const ownActions = (): JSX.Element => (
    <>
      <If
        when={trashed()}
        else={
          <>
            <IconButton icon="heart" tone="stage-foreground" filled={photo().favorite} pressed={photo().favorite} label="Favorite" onPress={() => void lib.favorite([photo().id], !photo().favorite)} />
            <IconButton icon="album" tone="stage-foreground" label="Add to album" onPress={() => void lib.addToAlbum([photo().id])} />
            {removal()}
          </>
        }
      >
        <IconButton icon="restore" tone="stage-foreground" label="Restore" onPress={() => void lib.restore([photo().id])} />
      </If>
      <IconButton icon={isWeb ? "download" : "open"} tone="stage-foreground" label={isWeb ? "Download original" : "Open in browser"} onPress={download} />
      <IconButton icon="info" tone="stage-foreground" pressed={details()} label="Details" onPress={() => details.set(!details())} />
      <IconButton icon="trash" tone="stage-foreground" label={trashed() ? "Delete permanently" : "Move to trash"} onPress={() => void (trashed() ? lib.destroy([photo().id]) : lib.trash([photo().id]))} />
    </>
  );
  return (
    <If when={lib.photo() !== null}>
      <Viewer
        photo={photo()}
        photos={lib.index() >= 0 ? lib.photos() : [photo()]}
        onShow={(id) => lib.show(id, true)}
        onClose={lib.close}
        onKey={(key) => {
          if (!own()) return;
          if (key === "i") details.set(!details());
          else if (trashed()) return;
          else if (key === "f") void lib.favorite([photo().id], !photo().favorite);
          else void lib.trash([photo().id]);
        }}
        loadMore={lib.loadMore}
        source={(p) => ({
          thumb: mediaUrl(p.id, "thumb"),
          // Previews are single frames, so an animated GIF has to come from the original.
          full: mediaUrl(p.id, p.mime === "image/gif" ? "original" : "preview"),
          video: p.kind === "video" && p.addedBy === null ? mediaUrl(p.id, "original") : undefined,
          label: p.description || p.filename || photoOf(p),
        })}
        actions={<If when={own()} else={removal()}>{ownActions()}</If>}
        caption={own() ? undefined : [`Added by ${photo().addedBy}`, photo().description, photo().kind === "video" && "Still from a video"].filter(Boolean).join(" · ")}
        side={
          <If when={details() && own()}>
            <Each of={[photo()]} key={(p) => p.id}>
              {(p) => <Details photo={p()} allTags={lib.summary()?.tags.map((t) => t.tag) ?? []} onSave={(patch) => lib.save(p().id, patch)} />}
            </Each>
          </If>
        }
      />
    </If>
  );
}
