// Photos whose date is only a guess: shows what a better one would be, and changes it once the owner says so.
import { computed, Image, List, signal, Text, View, type JSX } from "nsh";

import { MAX_DATES, type DateChange, type DateChanges, type DateCounts } from "../../src/shared";
import { mediaUrl, request, send } from "./api";
import { formatDay, NO_DATE, plural } from "./format";
import { askConfirm, Button, createAction, EDGE_GAP, Empty, ErrorText, Heading, Hint, TextButton, Tick, toast } from "./ui";

type Line = { id: string; group: "name" | "none"; change?: DateChange };

export function DatesToCheck(props: { bottom: number; header: JSX.Element; onChanged: () => void }) {
  const all = signal<DateChange[] | null>(null);
  const redated = signal(0);
  /** Left as they are. */
  const kept = signal<ReadonlySet<string>>(new Set());
  const { busy, error, run } = createAction();
  let reading = 0;

  /** Everything is read before anything can be changed, so nobody agrees to more than they could see. */
  const load = async () => {
    const mine = ++reading;
    all.set(null);
    const found: DateChange[] = [];
    redated.set((await request<DateCounts>("/api/dates/count")).redated);
    for (let after: string | null = ""; after !== null; ) {
      const page: DateChanges = await request(`/api/dates?after=${encodeURIComponent(after)}`);
      if (mine !== reading) return;
      found.push(...page.changes);
      after = page.next;
    }
    all.set(found.sort((a, b) => (a.from < b.from ? 1 : a.from > b.from ? -1 : 0)));
  };
  void run(load);

  const of = (group: Line["group"]) => (all() ?? []).filter((c) => (c.to === null) === (group === "none"));
  const lines = computed(() =>
    (["name", "none"] as const).flatMap((group): Line[] => {
      const list = of(group);
      return list.length ? [{ id: group, group }, ...list.map((change) => ({ id: change.id, group, change }))] : [];
    }),
  );
  const chosen = computed(() => (all() ?? []).filter((c) => !kept().has(c.id)));
  const keep = (ids: string[], on: boolean) => {
    const next = new Set(kept());
    for (const id of ids) on ? next.add(id) : next.delete(id);
    kept.set(next);
  };

  const change = async () => {
    const list = chosen();
    const named = list.filter((c) => c.to !== null).length;
    const what = [named && `${plural(named, "photo")} will get the date in ${named === 1 ? "its name" : "their names"}`, list.length - named && `${plural(list.length - named, "photo")} will go to the end of the library, under “No date”`].filter(Boolean).join(", and ");
    if (!(await askConfirm({ title: `Change ${plural(list.length, "date")}?`, body: `${what}. The files stay as they are, and you can undo this here.`, confirm: "Change dates" }))) return;
    await run(async () => {
      let changed = 0;
      try {
        for (let i = 0; i < list.length; i += MAX_DATES) {
          const changes = list.slice(i, i + MAX_DATES).map(({ id, from, to }) => ({ id, from, to }));
          changed += (await send<{ changed: number }>("POST", "/api/dates", { changes })).changed;
        }
        const skipped = list.length - changed;
        toast(`${plural(changed, "date")} changed${skipped ? `, ${skipped.toLocaleString()} skipped because something else changed them` : ""}`);
      } finally {
        props.onChanged();
        await load();
      }
    });
  };
  const undo = async () => {
    if (!(await askConfirm({ title: `Undo ${plural(redated(), "date change")}?`, body: "These photos get back the date they had before. Dates you set yourself since then stay.", confirm: "Undo" }))) return;
    await run(async () => {
      try {
        while ((await send<{ left: number }>("POST", "/api/dates/undo")).left > 0);
        toast("The earlier dates are back");
      } finally {
        props.onChanged();
        await load();
      }
    });
  };

  const heading = (group: Line["group"]) => {
    const ids = () => of(group).map((c) => c.id);
    const none = () => ids().every((id) => kept().has(id));
    return (
      <View class="gap-1 pb-1 pt-5">
        <View class="flex-row flex-wrap items-center gap-x-4">
          <Heading>{`${group === "name" ? "The name has a date" : NO_DATE} (${ids().length.toLocaleString()})`}</Heading>
          <TextButton label={none() ? "Select all" : "Select none"} onPress={() => keep(ids(), !none())} />
        </View>
        <Hint>
          {group === "name"
            ? "They get the date in their name."
            : "Neither the file nor its name has a date. They go to the end of the library. Photoflare can’t tell whether the date they have now is right, so untick those where it is."}
        </Hint>
      </View>
    );
  };
  const row = (change: DateChange) => (
    <View testID="date-change" class="flex-row items-center gap-3 border-b border-border py-2">
      <Tick on={!kept().has(change.id)} disabled={busy()} label={`Change the date of ${change.filename}`} onPress={() => keep([change.id], !kept().has(change.id))} />
      <View class="h-14 w-14 overflow-hidden rounded-md bg-muted"><Image src={mediaUrl(change.id, "thumb")} class="h-full w-full" /></View>
      <View class="min-w-0 flex-1">
        <Text class="text-[15px] text-foreground" style={{ numberOfLines: 1 }}>{change.filename}</Text>
        <Text class="text-[13px] text-muted-foreground">{`Now: ${formatDay(change.from)}, ${change.from.slice(11, 16)}`}</Text>
        <Text class="text-[13px] font-semibold text-foreground">{`New: ${change.to ? formatDay(change.to) : NO_DATE}`}</Text>
      </View>
    </View>
  );
  return (
    <List
      testID="dates-page"
      each={lines()}
      estimatedItemSize={78}
      header={
        <View class="gap-3 pb-1">
          {props.header}
          <If when={error()}><ErrorText>{error()}</ErrorText></If>
          <If when={error() && !all()}><View class="flex-row"><Button label="Try again" onPress={() => void run(load)} /></View></If>
          <If when={!error() && !all()}><Hint>Looking through your photos…</Hint></If>
          <If when={all()?.length}>
            <Hint>The files of these photos don’t say when they were taken, so the date they have now is a guess. Dates from the camera and dates you set yourself aren’t listed and never change here.</Hint>
            <View class="flex-row"><Button testID="change-dates" primary label={`Change ${plural(chosen().length, "date")}`} disabled={busy() || !chosen().length} onPress={() => void change()} /></View>
          </If>
          <If when={all() && redated() > 0}>
            <View class="flex-row flex-wrap items-center gap-x-4 gap-y-1">
              <Hint>{`${plural(redated(), "date")} changed here before.`}</Hint>
              <Button testID="undo-dates" label="Undo" disabled={busy()} onPress={() => void undo()} />
            </View>
          </If>
        </View>
      }
      empty={<If when={all() && !redated()}><Empty title="No dates to check" body="Every photo has a date from the camera, its name or you, or is under “No date”." /></If>}
      contentStyle={{ paddingBottom: props.bottom, paddingRight: EDGE_GAP }}
      style={{ flex: 1, marginRight: -EDGE_GAP }}
    >
      {(line) => <View class="max-w-[736px]">{line().change ? row(line().change!) : heading(line().group)}</View>}
    </List>
  );
}
