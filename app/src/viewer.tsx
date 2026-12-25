// One photo over everything: always dark, swiped or stepped through, zoomed with a pinch.
import { computed, effect, Image, keymap, List, openUrl, Scroll, signal, Text, untracked, Video, View, type JSX, type ListRef } from "nsh";
import { Button as Press, Input } from "nsh/base";

import type { DateFrom, Photo, SharedPhoto } from "../../src/shared";
import { formatBytes, formatTaken, plural } from "./format";
import type { Edit } from "./library";
import { onBackButton } from "./route";
import { asking, Icon, IconButton, isWide, Suggestions } from "./ui";

type ViewerPhoto = Pick<SharedPhoto, "id" | "kind" | "takenAt" | "dateFrom" | "description">;

export function Viewer<T extends ViewerPhoto>(props: {
  photo: T;
  /** The photos around it, or only itself. */
  photos: T[];
  onShow: (id: string) => void;
  onClose: () => void;
  onKey?: (key: "f" | "i" | "delete") => void;
  /** Where the pictures are, sharp and small; `video` when it should play. */
  source: (photo: T) => { thumb: string; full: string; video?: string; label: string };
  loadMore: () => void;
  actions?: JSX.Element;
  side?: JSX.Element;
  caption?: string;
}) {
  const size = signal({ width: 0, height: 0 });
  const index = computed(() => Math.max(0, props.photos.findIndex((p) => p.id === props.photo.id)));
  let list: ListRef | undefined;
  /** What the list shows, so that following the address and following the finger don't fight. */
  let shown = -1;

  const step = (by: number) => {
    const to = props.photos[index() + by];
    if (to) props.onShow(to.id);
  };
  effect(() => {
    const [at, width] = [index(), size().width];
    untracked(() => {
      if (at > props.photos.length - 10) props.loadMore();
      if (!width || !list) return;
      list.scrollToOffset({ offset: at * width, animated: shown >= 0 && Math.abs(at - shown) === 1 });
      shown = at;
    });
  });
  const settled = (offset: number) => {
    const at = Math.round(offset / (size().width || 1));
    if (at === shown || !props.photos[at]) return;
    shown = at;
    props.onShow(props.photos[at]!.id);
  };

  const key = (run: () => void) => () => void (asking() || run());
  const keys = { when: "notEditing" } as const;
  keymap.bind("left", key(() => step(-1)), keys);
  keymap.bind("right", key(() => step(1)), keys);
  keymap.bind("escape", key(() => props.onClose()), keys);
  keymap.bind("f", key(() => props.onKey?.("f")), keys);
  keymap.bind("i", key(() => props.onKey?.("i")), keys);
  keymap.bind("delete", key(() => props.onKey?.("delete")), keys);
  onBackButton(() => (props.onClose(), true));

  return (
    <View testID="viewer" role="dialog" accessibilityLabel={formatTaken(props.photo)} class="absolute inset-0 bg-stage" style={{ zIndex: 20 }}>
      <View class="flex-row items-center gap-1 px-2" style={{ paddingTop: "calc(env(safe-area-inset-top) + 6px)", paddingBottom: 6 }}>
        <IconButton icon="close" label="Close" tone="stage-foreground" onPress={props.onClose} />
        <Text class="flex-1 text-[15px] text-stage-foreground" style={{ numberOfLines: 1 }}>
          {formatTaken(props.photo)}
        </Text>
        <If when={isWide()}>{props.actions}</If>
      </View>
      <View class={`min-h-0 flex-1 ${isWide() ? "flex-row" : ""}`}>
        <View class="min-h-0 min-w-0 flex-1" onLayout={(e) => size.set(e.bounds.size)}>
          <If when={size().width > 0}>
            <List
              ref={(node) => (list = node)}
              testID="stage"
              each={props.photos}
              horizontal
              pagingEnabled
              scrollbar={false}
              estimatedItemSize={size().width}
              initialScrollIndex={untracked(index)}
              onScrollEnd={(e) => settled(e.offset.x)}
              style={{ flex: 1 }}
            >
              {(photo) => (
                <Slide source={props.source(photo())} width={size().width} height={size().height} current={photo().id === props.photo.id} />
              )}
            </List>
          </If>
          <If when={isWide() && index() > 0}>
            <IconButton icon="left" label="Previous" tone="stage-foreground" onPress={() => step(-1)} class="absolute left-2 top-1/2 bg-black/40" />
          </If>
          <If when={isWide() && index() < props.photos.length - 1}>
            <IconButton icon="right" label="Next" tone="stage-foreground" onPress={() => step(1)} class="absolute right-2 top-1/2 bg-black/40" />
          </If>
          <If when={props.caption}>
            <View class="pointer-events-none absolute inset-x-0 bottom-0 bg-black/50 px-5 py-3">
              <Text class="text-center text-[15px] text-stage-foreground">{props.caption}</Text>
            </View>
          </If>
        </View>
        {props.side}
      </View>
      <If when={!isWide() && props.actions}>
        <View class="flex-row justify-around" style={{ paddingTop: 4, paddingBottom: "calc(env(safe-area-inset-bottom) + 6px)" }}>
          {props.actions}
        </View>
      </If>
    </View>
  );
}

/** Shows the thumbnail straight away and the sharp copy over it once that has loaded. */
function Slide(props: { source: { thumb: string; full: string; video?: string; label: string }; width: number; height: number; current: boolean }) {
  const box = () => ({ width: props.width, height: props.height });
  return (
    <View style={box()}>
      <If
        when={props.current && props.source.video}
        else={
          <Scroll maximumZoomScale={5} scrollbar={false} style={{ flex: 1 }}>
            <View style={box()}>
              <Image src={props.source.thumb} fadeDuration={0} class="absolute inset-0 object-contain" />
              <Image src={props.source.full} accessibilityLabel={props.source.label} class="absolute inset-0 object-contain" />
            </View>
          </Scroll>
        }
      >
        <Video src={props.source.video ?? ""} poster={props.source.full} controls style={{ flex: 1 }} />
      </If>
    </View>
  );
}

const STAGE_FIELD =
  "min-h-10 rounded-lg border border-stage-line bg-stage px-3 py-2 text-[16px] text-stage-foreground placeholder:text-stage-muted focus:border-stage-primary";

const Label = (props: { children: string }) => <Text class="text-[13px] text-stage-muted">{props.children}</Text>;

/** "2024-05-01 10:00" or with seconds → the way the library stores it; `null` for dates that don't exist. */
export function readTime(text: string): string | null {
  const m = text.trim().match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/);
  if (!m) return null;
  const iso = `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6] ?? "00"}`;
  const date = new Date(`${iso}Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(iso) ? iso : null;
}

const DATE_FROM: Record<DateFrom, string> = {
  name: "This date is from its name.",
  file: "This is when it was last changed.",
  unsure: "This may be when it was last changed, or when it was put into the place it was imported from.",
  none: "Write the date here if you know it, like 2024-05-01 18:30.",
};

/** Belongs to one photo: it is made anew for the next. */
export function Details(props: { photo: Photo; allTags: string[]; onSave: (patch: Edit) => void }) {
  const description = signal(props.photo.description);
  const showTime = () => (props.photo.dateFrom === "none" ? "" : props.photo.takenAt.replace("T", " "));
  const taken = signal(showTime());
  const badTime = signal(false);
  const newTag = signal("");

  const saveTime = () => {
    if (taken().trim() === showTime()) return badTime.set(false);
    const value = readTime(taken());
    badTime.set(value === null);
    if (value && value !== props.photo.takenAt) props.onSave({ takenAt: value });
  };
  const addTag = (text: string) => {
    const value = text.trim().toLowerCase().replace(/\s+/g, " ");
    if (value && !props.photo.tags.includes(value)) props.onSave({ tags: [...props.photo.tags, value] });
    newTag.set("");
  };
  const facts = (): [string, string | null][] => [
    ["File", props.photo.filename],
    ["Size", `${props.photo.width} × ${props.photo.height}, ${formatBytes(props.photo.size)}`],
    ["Camera", props.photo.camera],
    ["Lens", props.photo.lens],
    ["Exposure", props.photo.exposure],
  ];
  const place = () => {
    const { lat, lon } = props.photo;
    return lat !== null && lon !== null ? { text: `${lat.toFixed(4)}, ${lon.toFixed(4)}`, url: `https://www.openstreetmap.org/?mlat=${lat}&mlon=${lon}#map=15/${lat}/${lon}` } : null;
  };
  return (
    <Scroll
      testID="details"
      accessibilityLabel="Details"
      keyboardShouldPersistTaps="handled"
      class={`bg-stage-raised ${isWide() ? "w-[320px] flex-none" : "max-h-[55%] flex-none rounded-t-xl"}`}
    >
      <View class="gap-4 p-4">
        <View class="gap-1.5">
          <Label>Description</Label>
          <Input
            testID="description"
            accessibilityLabel="Description"
            multiline
            value={description()}
            onChange={(e) => description.set(e.value)}
            onBlur={() => description().trim() !== props.photo.description && props.onSave({ description: description().trim() })}
            maxLength={2000}
            placeholder="What’s happening here?"
            class={`${STAGE_FIELD} min-h-20`}
          />
        </View>
        <View class="gap-1.5">
          <Label>Taken</Label>
          <Input
            testID="taken"
            accessibilityLabel="Taken"
            value={taken()}
            onChange={(e) => taken.set(e.value)}
            onBlur={saveTime}
            placeholder="No date"
            keyboardType="numbers-and-punctuation"
            class={STAGE_FIELD}
          />
          <If when={badTime()}>
            <Text class="text-[13px] text-stage-primary">Not saved. Write it like 2024-05-01 18:30.</Text>
          </If>
          <If when={props.photo.dateFrom}>
            <Text testID="date-from" class="text-[13px] text-stage-muted">{`The file doesn’t say when it was taken. ${DATE_FROM[props.photo.dateFrom!]}`}</Text>
          </If>
          <If when={props.photo.dateFrom && props.photo.dateFrom !== "none"}>
            <Press testID="date-right" onPress={() => props.onSave({ takenAt: props.photo.takenAt })} class="min-h-8 justify-center self-start">
              <Text class="text-[15px] text-stage-primary">This date is right</Text>
            </Press>
          </If>
        </View>
        <View class="gap-1.5">
          <Label>{props.photo.tags.length ? plural(props.photo.tags.length, "tag") : "Tags"}</Label>
          <View class="flex-row flex-wrap gap-1.5">
            <Each of={props.photo.tags}>
              {(tag) => (
                <View class="flex-row items-center gap-1.5 rounded-full bg-stage-well py-1 pl-3 pr-1.5">
                  <Text class="text-[14px] text-stage-foreground">{tag()}</Text>
                  <Press accessibilityLabel={`Remove tag ${tag()}`} hitSlop={8} onPress={() => props.onSave({ tags: props.photo.tags.filter((t) => t !== tag()) })} class="p-1">
                    <Icon name="close" size={12} tone="stage-foreground" />
                  </Press>
                </View>
              )}
            </Each>
          </View>
          <Input
            testID="add-tag"
            accessibilityLabel="Add a tag"
            placeholder="Add a tag"
            value={newTag()}
            onChange={(e) => newTag.set(e.value)}
            onSubmit={() => addTag(newTag())}
            submitBehavior="submit"
            autoCapitalize="none"
            returnKeyType="done"
            maxLength={50}
            class={STAGE_FIELD}
          />
          <If when={newTag().trim()}>
            <Suggestions all={props.allTags.filter((t) => !props.photo.tags.includes(t))} typed={newTag()} onPick={addTag} />
          </If>
        </View>
        <Each of={facts().filter(([, value]) => value)} key={([name]) => name}>
          {(fact) => (
            <View class="gap-0.5">
              <Label>{fact()[0]}</Label>
              <Text class="select-text text-[15px] text-stage-foreground">{fact()[1] ?? ""}</Text>
            </View>
          )}
        </Each>
        <If when={place()}>
          <View class="gap-0.5">
            <Label>Place</Label>
            <Text role="link" onPress={() => void openUrl(place()!.url)} class="text-[15px] text-stage-foreground underline">{place()?.text ?? ""}</Text>
          </View>
        </If>
      </View>
    </Scroll>
  );
}
