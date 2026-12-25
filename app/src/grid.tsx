// Photos by day, in rows that fill the width. Only the rows near the screen exist.
import { computed, Image, List, Scroll, Text, View, type JSX } from "nsh";
import { Button as Press } from "nsh/base";

import type { Month, SharedPhoto } from "../../src/shared";
import { formatDay, formatDuration, formatMonth, formatTaken, nextMonth, NO_DATE, plural } from "./format";
import { page } from "./route";
import { EDGE_GAP, Icon, TextButton } from "./ui";

/** The part of a photo the grid needs; owner photos and shared photos both have it. */
export type GridPhoto = Pick<SharedPhoto, "id" | "kind" | "width" | "height" | "takenAt" | "dateFrom"> & { favorite?: boolean; duration?: number | null };

interface Tile { photo: GridPhoto; width: number }
interface Group { label: string; ids: string[]; tiles: Tile[]; width: number }
export interface Row { id: string; height: number; heading: boolean; groups: Group[] }

const GAP = 4;
const BETWEEN = 20;
const HEADING = 44;
/** Room for "Wed, 24 December 2025" and its Select button. */
const MIN_GROUP = 210;

/** Panoramas and tall screenshots are cropped so they can't take over a row. */
const ratioOf = (photo: GridPhoto) => Math.min(Math.max(photo.width / photo.height || 1, 0.6), 2.6);

const dayOf = (photo: GridPhoto) => (photo.dateFrom === "none" ? "" : photo.takenAt.slice(0, 10));

/** Short days share a row; a longer day takes rows of its own, stretched to fill the width. */
export function layOut(photos: readonly GridPhoto[], width: number, target: number, dayLabel = formatDay): Row[] {
  const rows: Row[] = [];
  if (width <= 0) return rows;
  let band: Group[] = [];
  const flush = () => {
    if (band.length) rows.push({ id: band[0]!.ids[0]!, height: target, heading: true, groups: band });
    band = [];
  };
  for (let from = 0; from < photos.length; ) {
    const day = dayOf(photos[from]!);
    let to = from + 1;
    while (to < photos.length && dayOf(photos[to]!) === day) to++;
    const group = photos.slice(from, to);
    from = to;

    const label = day ? dayLabel(group[0]!.takenAt) : NO_DATE;
    const ids = group.map((p) => p.id);
    const natural = group.reduce((sum, p) => sum + ratioOf(p) * target, 0) + (group.length - 1) * GAP;
    if (natural <= width) {
      const needs = Math.min(width, Math.max(natural, MIN_GROUP));
      const used = band.reduce((sum, g) => sum + g.width + BETWEEN, 0);
      if (band.length && used + needs > width) flush();
      band.push({ label, ids, tiles: group.map((photo) => ({ photo, width: ratioOf(photo) * target })), width: needs });
      continue;
    }
    flush();
    let line: GridPhoto[] = [];
    let ratios = 0;
    let first = true;
    const push = (height: number) => {
      const tiles = line.map((photo) => ({ photo, width: ratioOf(photo) * height }));
      rows.push({ id: line[0]!.id, height, heading: first, groups: [{ label, ids, tiles, width }] });
      first = false;
      line = [];
      ratios = 0;
    };
    for (const photo of group) {
      line.push(photo);
      ratios += ratioOf(photo);
      const room = width - (line.length - 1) * GAP;
      if (ratios * target >= room) push(room / ratios);
    }
    if (line.length) push(target);
  }
  flush();
  return rows;
}

export function Grid(props: {
  photos: GridPhoto[]; width: number; src: (id: string) => string; onOpen: (id: string) => void;
  selected?: ReadonlySet<string>; onSelect?: (ids: string[], on: boolean) => void;
  loadMore: () => void; onRefresh?: () => void; header?: JSX.Element; footer?: JSX.Element; empty?: JSX.Element; bottom: number;
  /** What to call a day, instead of its date. */
  dayLabel?: (takenAt: string) => string;
}) {
  const target = () => (props.width < 600 ? 118 : 210);
  const rows = computed(() => layOut(props.photos, props.width, target(), props.dayLabel));
  const selecting = () => (props.selected?.size ?? 0) > 0;
  /** Without a pointer to reveal them, checks would be invisible and still take taps; a long press starts selecting. */
  const checks = () => props.onSelect !== undefined && (selecting() || page().hover);
  let anchor: string | null = null;

  const toggle = (id: string, range: boolean) => {
    const on = !props.selected?.has(id);
    const list = props.photos;
    const from = range ? list.findIndex((p) => p.id === anchor) : -1;
    const to = list.findIndex((p) => p.id === id);
    anchor = id;
    props.onSelect?.(from < 0 ? [id] : list.slice(Math.min(from, to), Math.max(from, to) + 1).map((p) => p.id), on || from >= 0);
  };

  return (
    <List
      testID="grid"
      each={rows()}
      estimatedItemSize={target() + GAP}
      onLoadMore={() => props.loadMore()}
      loadMoreThreshold={2}
      header={<>{props.header}</>}
      footer={<>{props.footer}</>}
      empty={<>{props.empty}</>}
      contentStyle={{ paddingBottom: props.bottom, paddingRight: EDGE_GAP }}
      style={{ flex: 1, marginRight: -EDGE_GAP }}
    >
      {(row) => (
        <View class="flex-row" style={{ gap: BETWEEN, paddingBottom: GAP }}>
          <Each of={row().groups} key="index">
            {(group) => (
              <View style={{ width: group().width }}>
                <If when={row().heading}>
                  <DayHeading group={group()} selected={props.selected} onSelect={checks() ? props.onSelect : undefined} selecting={selecting()} />
                </If>
                <View class="flex-row" style={{ gap: GAP, height: row().height }}>
                  <Each of={group().tiles} key="index">
                    {(tile) => (
                      <TileView
                        tile={tile()}
                        height={row().height}
                        src={props.src(tile().photo.id)}
                        selected={props.selected?.has(tile().photo.id) ?? false}
                        selecting={selecting()}
                        onPress={(shift) => (selecting() ? toggle(tile().photo.id, shift) : props.onOpen(tile().photo.id))}
                        checks={checks()}
                        onCheck={(shift) => props.onSelect && toggle(tile().photo.id, shift)}
                      />
                    )}
                  </Each>
                </View>
              </View>
            )}
          </Each>
        </View>
      )}
    </List>
  );
}

function DayHeading(props: { group: Group; selected?: ReadonlySet<string>; onSelect?: (ids: string[], on: boolean) => void; selecting: boolean }) {
  const all = () => props.group.ids.every((id) => props.selected?.has(id));
  return (
    <View class="group flex-row items-end gap-2.5 pb-1.5" style={{ height: HEADING }}>
      <Text role="header" class="shrink text-sm font-semibold text-foreground" style={{ numberOfLines: 1 }}>{props.group.label}</Text>
      <If when={props.onSelect}>
        <Press
          accessibilityLabel={`${all() ? "Deselect" : "Select"} ${props.group.label}`}
          hitSlop={8}
          onPress={() => props.onSelect?.(props.group.ids, !all())}
          class={props.selecting ? "opacity-100" : "opacity-0 focus-visible:opacity-100 group-hover:opacity-100"}
        >
          <Text class="text-[13px] text-primary">{all() ? "Deselect" : "Select"}</Text>
        </Press>
      </If>
    </View>
  );
}

function TileView(props: {
  tile: Tile; height: number; src: string; selected: boolean; selecting: boolean; onPress: (shift: boolean) => void; checks: boolean; onCheck: (shift: boolean) => void;
}) {
  const photo = () => props.tile.photo;
  const label = () => `${photo().kind === "video" ? "Video" : "Photo"}${photo().dateFrom === "none" ? " without a date" : ` ${formatTaken(photo(), "from ").replace("  ", ", ")}`}`;
  return (
    <View class="group overflow-hidden rounded-[3px] bg-muted" style={{ width: props.tile.width, height: props.height }}>
      <View
        role="button"
        accessibilityLabel={label()}
        accessibilityState={{ selected: props.selected }}
        onPress={(e) => props.onPress(e.modifiers?.shift ?? false)}
        onLongPress={() => props.onCheck(false)}
        class="absolute inset-0 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
      >
        <Image src={props.src} class={`h-full w-full transition-transform ${props.selected ? "scale-90" : ""}`} />
      </View>
      <If when={props.checks}>
        <View
          role="checkbox"
          accessibilityLabel={`Select ${label()}`}
          accessibilityState={{ checked: props.selected }}
          onPress={(e) => props.onCheck(e.modifiers?.shift ?? false)}
          class={`absolute left-1.5 top-1.5 h-7 w-7 items-center justify-center rounded-full border-2 ${
            props.selected ? "border-primary bg-primary" : "border-white bg-black/35"
          } ${props.selecting ? "opacity-100" : "opacity-0 focus-visible:opacity-100 group-hover:opacity-100"}`}
        >
          <If when={props.selected}>
            <Icon name="check" size={16} tone="primary-foreground" />
          </If>
        </View>
      </If>
      <If when={photo().kind === "video"}>
        <View class="pointer-events-none absolute bottom-1.5 right-1.5 flex-row items-center gap-1 rounded bg-black/50 px-1.5 py-0.5">
          <Icon name="play" filled size={12} tone="stage-foreground" />
          <Text class="text-[12px] text-stage-foreground">{photo().duration ? formatDuration(photo().duration!) : "Video"}</Text>
        </View>
      </If>
      <If when={photo().favorite}>
        <View class="pointer-events-none absolute bottom-1.5 left-1.5 rounded bg-black/50 p-1">
          <Icon name="heart" filled size={14} tone="stage-foreground" />
        </View>
      </If>
    </View>
  );
}

/** The library's shape over time: one bar per month, as long as that month is full. */
export function Timeline(props: { months: Month[]; before: string | null; onJump: (before: string | null) => void }) {
  const max = () => Math.max(...props.months.map((m) => m.count));
  return (
    <Scroll scrollbar={false} accessibilityLabel="Jump to a month" class="w-[84px] flex-none pl-3 pt-[72px]">
      <Each of={props.months} key={(m) => m.month}>
        {(m, i) => {
          const year = () => m().month.slice(0, 4);
          const target = () => nextMonth(m().month);
          return (
            <View class="pr-3">
              <If when={props.months[i() - 1]?.month.slice(0, 4) !== year()}>
                <Text class="pb-0.5 pt-2 text-right text-xs text-muted-foreground">{year() || NO_DATE}</Text>
              </If>
              <Press
                accessibilityLabel={`${formatMonth(m().month)}, ${plural(m().count, "item")}`}
                onPress={() => props.onJump(i() === 0 ? null : target())}
                class="group h-[11px] flex-row items-center justify-end"
              >
                <View
                  class={`h-1 rounded-sm group-hover:h-[7px] ${props.before === target() ? "bg-primary" : "bg-muted-foreground/50 group-hover:bg-muted-foreground"}`}
                  style={{ width: `${Math.max(12, Math.sqrt(m().count / max()) * 100)}%` }}
                />
              </Press>
            </View>
          );
        }}
      </Each>
    </Scroll>
  );
}

export const LoadFailed = (props: { error: string; onRetry: () => void }) => (
  <View class="flex-row flex-wrap items-center gap-2 py-4">
    <Text class="text-[15px] text-muted-foreground">{props.error}</Text>
    <TextButton label="Try again" onPress={props.onRetry} />
  </View>
);
