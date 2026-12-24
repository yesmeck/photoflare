// Bringing photos in from another place. The page's own code does the work (web/importer.ts), so it goes on while
// someone looks at other pages; this is where it is set up and followed.
import { effect, host, openUrl, Scroll, signal, Text, untracked, View, type JSX } from "nsh";
import { Button as Press, Progress, Switch } from "nsh/base";

import type { SourceInfo, SourcePage, Sources } from "../../src/shared";
import type { Issue, State } from "../web/importer";
import { pageOrigin } from "./account";
import { send } from "./api";
import { formatBytes, plural } from "./format";
import { isWeb } from "./route";
import { askConfirm, Button, Empty, ErrorText, Heading, Hint, Icon, TextButton } from "./ui";

const state = signal<State>(null);
let onEnd = () => {};
if (isWeb) {
  host.on("import.change", (next) => {
    const wasRunning = untracked(state)?.phase === "running";
    state.set(next as unknown as State);
    if (wasRunning && untracked(state)?.phase !== "running") onEnd();
  });
}

const Card = (props: { children: JSX.Element }) => <View class="gap-3 rounded-xl bg-card p-4">{props.children}</View>;
const nameOf = (folder: string) => folder.split("/").at(-2) || folder;
const PLACES: Record<string, string> = { eu: "Kept in the EU", us: "Kept in the US", fedramp: "FedRAMP" };

export function Import(props: { admin: boolean; bottom: number; onImported: () => void }) {
  const found = signal<Sources | null>(null);
  const error = signal("");
  /** Choosing folders although there is an earlier import. */
  const again = signal(false);
  onEnd = props.onImported;

  const attempt = async (run: () => Promise<unknown>) => {
    error.set("");
    try {
      await run();
    } catch (err) {
      error.set((err as Error).message);
    }
  };
  const call = (name: string, args: unknown = null) => attempt(() => host.call(`import.${name}`, args as never, { timeout: 0 }));

  if (isWeb && props.admin) {
    void attempt(async () => {
      found.set(await send<Sources>("GET", "/api/import"));
      state.set((await host.call("import.state")) as unknown as State);
    });
  }
  const choosing = () => again() || !state();
  const sources = () => found()?.sources ?? [];
  return (
    <Scroll class="-mr-4 flex-1" testID="import-page">
      <View class="max-w-[736px] gap-3 pr-4 pt-2" style={{ paddingBottom: props.bottom }}>
        <If when={error()}><ErrorText>{error()}</ErrorText></If>
        <If when={!props.admin}><Empty title="Only the admin can import" body="Ask the person who runs this library." /></If>
        <If when={props.admin && !isWeb}>
          <Card>
            <Hint>Importing works in a browser on a computer or phone.</Hint>
            <View class="flex-row"><Button icon="open" label="Open in browser" onPress={() => void openUrl(`${pageOrigin()}/import`)} /></View>
          </Card>
        </If>
        <If when={found()?.problem}><ErrorText>{found()!.problem!}</ErrorText></If>
        <If when={found() && !sources().length && !found()!.problem}>
          <If
            when={found()!.byKey}
            else={<Empty title="Nothing to import from yet" body="Connect the storage buckets that have your photos first. The README says how, under Importing." />}
          >
            <Empty title="There is no bucket to import from" body="The only bucket in this Cloudflare account is the one this library is stored in." />
          </If>
        </If>
        <If when={sources().length > 0}>
          <If when={choosing()}>
            <Choose
              sources={sources()}
              byKey={found()!.byKey}
              onError={(message) => error.set(message)}
              onCheck={(source, folders) => { again.set(false); void call("check", { source, folders }); }}
              onCancel={state() ? () => again.set(false) : undefined}
            />
          </If>
          <If when={!choosing()}>
            <Status state={state()!} from={sources().find((s) => s.id === state()?.source)?.name} call={call} onAgain={() => again.set(true)} />
            <Each of={["failed", "skipped", "date"] as const}>
              {(kind) => <Issues kind={kind()} count={state()?.counts[kind()] ?? 0} />}
            </Each>
          </If>
        </If>
      </View>
    </Scroll>
  );
}

function Tick(props: { on: boolean; label: string; disabled?: boolean; onPress: () => void }) {
  return (
    <Press
      role="checkbox"
      accessibilityLabel={props.label}
      accessibilityState={{ checked: props.on }}
      disabled={props.disabled}
      onPress={props.onPress}
      class="h-11 w-11 items-center justify-center rounded-lg disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-ring"
    >
      <View class={`h-6 w-6 items-center justify-center rounded-md border ${props.on ? "border-primary bg-primary" : "border-muted-foreground"}`}>
        <If when={props.on}><Icon name="check" size={16} tone="primary-foreground" /></If>
      </View>
    </Press>
  );
}

/** This many pages are gone through in search of a first folder, because files may come before it. */
const PAGES = 10;

function Choose(props: { sources: SourceInfo[]; byKey: boolean; onError: (message: string) => void; onCheck: (source: string, folders: string[]) => void; onCancel?: () => void }) {
  const source = signal<SourceInfo | null>(props.sources.length === 1 ? props.sources[0]! : null);
  const folder = signal("");
  const chosen = signal<ReadonlySet<string>>(new Set());
  const folders = signal<string[]>([]);
  const files = signal(0);
  const next = signal<string | null>(null);
  const loading = signal(false);
  const failed = signal(false);
  let asked = 0;

  const load = async (more = false) => {
    const mine = ++asked;
    const from = source();
    if (!more) {
      folders.set([]);
      files.set(0);
      next.set(null);
    }
    failed.set(false);
    loading.set(from !== null);
    if (!from) return;
    props.onError("");
    try {
      for (let pages = 0, some = false; pages < PAGES && !some && (pages === 0 || next()); pages++) {
        const query = new URLSearchParams({ folder: folder(), ...(next() ? { next: next()! } : {}) });
        const page = await send<SourcePage>("GET", `/api/import/${encodeURIComponent(from.id)}/files?${query}`);
        if (mine !== asked) return;
        folders.set([...folders(), ...page.folders]);
        files.set(files() + page.files.length);
        next.set(page.next);
        some = page.folders.length > 0;
      }
    } catch (err) {
      if (mine !== asked) return;
      failed.set(true);
      props.onError((err as Error).message);
    } finally {
      if (mine === asked) loading.set(false);
    }
  };
  effect(() => {
    source();
    folder();
    untracked(() => void load());
  });
  const pick = (from: SourceInfo | null) => {
    chosen.set(new Set());
    folder.set("");
    source.set(from);
  };

  const covered = (path: string) => [...chosen()].some((other) => other !== path && path.startsWith(other));
  const toggle = (path: string) => {
    const set = new Set(chosen());
    if (!set.delete(path)) {
      for (const other of set) if (other.startsWith(path)) set.delete(other);
      set.add(path);
    }
    chosen.set(set);
  };
  const row = (path: string, label: string, open: boolean) => (
    <View class="flex-row items-center border-b border-border">
      <Tick on={chosen().has(path) || covered(path)} disabled={covered(path)} label={`Import ${label}`} onPress={() => toggle(path)} />
      <Press
        accessibilityLabel={open ? `Open ${label}` : label}
        disabled={!open && covered(path)}
        onPress={() => (open ? folder.set(path) : toggle(path))}
        class="min-h-12 min-w-0 flex-1 flex-row items-center gap-2 px-1 active:opacity-70"
      >
        <Text class="min-w-0 flex-1 text-[15px] text-card-foreground" style={{ numberOfLines: 1 }}>{label}</Text>
        <If when={open}><Icon name="right" size={16} tone="muted-foreground" /></If>
      </Press>
    </View>
  );
  const summary = () => {
    const list = [...chosen()].sort().map((path) => path.replace(/\/$/, ""));
    if (!list.length) return "Nothing chosen yet";
    if (list[0] === "") return "Everything in this bucket is chosen";
    return `${plural(list.length, "folder")} chosen: ${list.slice(0, 5).join(", ")}${list.length > 5 ? ` and ${list.length - 5} more` : ""}`;
  };
  const count = () => `${files().toLocaleString()} ${files() === 1 ? "file" : "files"}`;
  const complete = () => !loading() && !failed() && !next();
  const empty = () => complete() && !files() && !folders().length;
  const about = (s: SourceInfo) => (s.kind === "bound" ? "Connected when the app was deployed" : s.jurisdiction ? (PLACES[s.jurisdiction] ?? s.jurisdiction) : "");
  return (
    <>
      <Card>
        <Heading>1. Choose a bucket</Heading>
        <If
          when={source()}
          else={
            <View>
              <Each of={props.sources} key={(s) => s.id}>
                {(s) => (
                  <Press
                    accessibilityLabel={`Import from ${s().name}`}
                    onPress={() => pick(s())}
                    class="min-h-12 flex-row items-center gap-3 border-b border-border px-1 py-2 active:opacity-70"
                  >
                    <View class="min-w-0 flex-1">
                      <Text class="text-[15px] text-card-foreground">{s().name}</Text>
                      <If when={about(s())}><Hint>{about(s())}</Hint></If>
                    </View>
                    <Icon name="right" size={16} tone="muted-foreground" />
                  </Press>
                )}
              </Each>
            </View>
          }
        >
          <View class="min-h-11 flex-row items-center gap-3">
            <Text testID="bucket" class="min-w-0 flex-1 text-[15px] font-semibold text-card-foreground">{source()?.name}</Text>
            <If when={props.sources.length > 1}><TextButton label="Choose another" onPress={() => pick(null)} /></If>
          </View>
        </If>
        <If when={!props.byKey}>
          <Hint>This bucket was chosen when the app was deployed. To choose from all your buckets here, set up a read-only key. The README says how, under Importing.</Hint>
        </If>
        <Hint>Files are only copied. Nothing in the bucket is changed or deleted.</Hint>
      </Card>
      <If when={source()}>
        <Card>
          <Heading>2. Choose folders</Heading>
          <If when={empty() && !folder()} else={<Hint>Tick one or more, or open a folder to choose inside it.</Hint>}>
            <Hint>This bucket is empty, so there is nothing to import.</Hint>
          </If>
          <If when={folder()}>
            <View class="flex-row items-center gap-2">
              <TextButton label="Up" onPress={() => folder.set(folder().replace(/[^/]*\/$/, ""))} />
              <Text class="min-w-0 flex-1 text-[15px] text-muted-foreground" style={{ numberOfLines: 1 }}>{folder().slice(0, -1)}</Text>
            </View>
          </If>
          <If when={!(empty() && !folder())}>
            <View>
              <Each of={[folder()]} key={(path) => path}>
                {(path) => row(path(), path() ? `Everything in ${nameOf(path())}` : "Everything in this bucket", false)}
              </Each>
              <Each of={folders()} key={(path) => path}>{(path) => row(path(), nameOf(path()), true)}</Each>
            </View>
          </If>
          <If when={loading()}><Hint>Looking for folders…</Hint></If>
          <If when={complete() && !folders().length && !(empty() && !folder())}>
            <Hint>
              {folder()
                ? `There are no more folders in here, only ${count()}.`
                : `This bucket has no folders, only ${count()}. Tick “Everything in this bucket” to import ${files() === 1 ? "it" : "them"}.`}
            </Hint>
          </If>
          <If when={!loading() && files() > 0 && (folders().length > 0 || next())}><Hint>{`Not in a folder of their own: ${next() ? "at least " : ""}${count()}`}</Hint></If>
          <If when={!loading() && next()}><View class="flex-row"><TextButton label="Look for more folders" onPress={() => void load(true)} /></View></If>
          <If when={!(empty() && !folder())}>
            <View class="flex-row items-center gap-2">
              <Text testID="chosen" accessibilityLiveRegion="polite" class="min-w-0 flex-1 text-[15px] font-semibold text-card-foreground">{summary()}</Text>
              <If when={chosen().size > 0}><TextButton label="Clear" onPress={() => chosen.set(new Set())} /></If>
            </View>
          </If>
        </Card>
        <Card>
          <Heading>3. Check, then start</Heading>
          <Hint>Continue only checks how much there is. Nothing is copied until you press “Start import” after that.</Hint>
          <View class="flex-row flex-wrap gap-2">
            <Button testID="check" primary label="Continue" disabled={!chosen().size} onPress={() => props.onCheck(source()!.id, [...chosen()])} />
          </View>
        </Card>
      </If>
      <If when={props.onCancel}><View class="flex-row"><Button label="Cancel" onPress={() => props.onCancel!()} /></View></If>
    </>
  );
}

function Status(props: { state: NonNullable<State>; from?: string; call: (name: string, args?: unknown) => Promise<void>; onAgain: () => void }) {
  const now = () => props.state;
  const albums = signal(true);
  const all = () => now().total.files + now().total.unsupported;
  const seen = () => Math.min(all(), now().added + now().known + now().counts.skipped + now().counts.failed);
  const found = () => `${plural(now().total.files, "photo or video", "photos and videos")}, ${formatBytes(now().total.bytes)}`;
  const title = () => {
    switch (now().phase) {
      case "checking": return "Counting…";
      case "ready": return "Ready to import";
      case "running": return now().round > 0 ? "Trying again" : `Importing ${Math.min(seen() + 1, all()).toLocaleString()} of ${all().toLocaleString()}`;
      case "paused": return "Paused";
      case "done": return "Import finished";
    }
  };
  const startOver = async () => {
    if (now().phase === "paused" && !(await askConfirm({ title: "Choose again?", body: "What was imported stays in your library. Once you continue with other folders or another bucket, this import can’t be carried on. Choosing the same folders later adds only what is missing.", confirm: "Choose again" }))) return;
    props.onAgain();
  };
  return (
    <Card>
      <Text testID="import-status" role="header" accessibilityLiveRegion="polite" class="text-lg font-semibold text-card-foreground">{title()}</Text>
      <If when={props.from}><Hint>{`From: ${props.from}`}</Hint></If>
      <If when={now().phase === "checking" || now().phase === "ready"}>
        <Text testID="import-total" class="text-[15px] text-card-foreground">{found()}</Text>
        <If when={now().total.unsupported > 0}>
          <Hint>{`${plural(now().total.unsupported, "other file")} can’t be imported. They’ll be listed here.`}</Hint>
        </If>
      </If>
      <If when={now().phase === "ready"}>
        <Switch
          accessibilityLabel="Make an album of each folder"
          checked={albums()}
          onChange={(e) => albums.set(e.checked)}
          class="min-h-11 flex-row-reverse items-center justify-between gap-3"
          trackClass="h-7 w-12 rounded-full bg-muted p-0.5 checked:bg-primary"
          thumbClass="h-6 w-6 rounded-full bg-white shadow checked:translate-x-5"
        >
          <Text class="flex-1 text-[15px] text-card-foreground">Make an album of each folder</Text>
        </Switch>
        <Text class="text-[15px] text-card-foreground">Nothing has been copied yet. Press “Start import” to begin.</Text>
      </If>
      <If when={now().phase === "running" || now().phase === "paused"}>
        <Progress value={all() ? (seen() / all()) * 100 : 0} accessibilityLabel="Importing" trackClass="h-1.5 overflow-hidden rounded-full bg-muted" indicatorClass="h-1.5 rounded-full bg-primary" />
      </If>
      <If when={["running", "paused", "done"].includes(now().phase)}>
        <Text testID="import-counts" class="text-[15px] text-card-foreground">
          {[`${plural(now().added, "item")} added`, `${now().known.toLocaleString()} already in your library`, `${now().counts.skipped.toLocaleString()} skipped`, `${now().counts.failed.toLocaleString()} failed`].join(", ")}
        </Text>
      </If>
      <If when={now().phase === "done" && now().added > 0}>
        <Hint>New ones are in your library, sorted by the date each was taken, so older ones are further down.</Hint>
      </If>
      <If when={now().phase === "paused" && now().note}><ErrorText>{now().note}</ErrorText></If>
      <If when={now().phase === "running"}><Hint>Keep this tab open. If it closes, come back here in this browser and continue.</Hint></If>
      <View class="flex-row flex-wrap gap-2">
        <If when={now().phase === "ready"}>
          <Button testID="import-start" primary label="Start import" disabled={!all()} onPress={() => void props.call("start", { albums: albums() })} />
        </If>
        <If when={now().phase === "paused"}>
          <Button testID="import-continue" primary label="Continue" onPress={() => void props.call("continue")} />
        </If>
        <If when={now().phase === "done" && now().counts.failed > 0}>
          <Button testID="import-retry" primary label="Try the failed ones again" onPress={() => void props.call("retry")} />
        </If>
        <If
          when={now().phase === "running" || now().phase === "checking"}
          else={<Button label={now().phase === "done" ? "Import more" : "Choose other folders"} onPress={() => void startOver()} />}
        >
          <Button testID="import-stop" label={now().phase === "checking" ? "Cancel" : "Stop"} onPress={() => void props.call("stop")} />
        </If>
      </View>
      <If when={now().phase === "ready"}>
        <Hint>{`This stores a second copy, so it takes about ${formatBytes(now().total.bytes)} more storage, plus smaller previews.`}</Hint>
        <Hint>Photos whose file doesn’t say when they were taken get the date the file was last changed, or else the day it was put into the source. Those dates may be wrong, so they’ll be listed here.</Hint>
        <Hint>Cloudflare’s free plan allows 100,000 requests and 100,000 database writes a day, which is roughly 5,000 photos. If a limit is reached the import pauses, your library is unavailable until 00:00 UTC, and you can continue after that. The paid plan has no daily limits.</Hint>
      </If>
    </Card>
  );
}

const TITLES: Record<Issue["kind"], string> = { failed: "Failed", skipped: "Skipped", date: "Dates to check" };

function Issues(props: { kind: Issue["kind"]; count: number }) {
  const list = signal<Issue[]>([]);
  let asked = 0;
  const load = async (after: string) => {
    const mine = ++asked;
    const more = (await host.call("import.issues", { kind: props.kind, after })) as unknown as Issue[];
    if (mine === asked) list.set(after ? [...list(), ...more] : more);
  };
  // Not at every file: a long list would jump about while someone reads it.
  effect(() => {
    if (props.count <= untracked(list).length || untracked(list).length < 50) untracked(() => void load(""));
  });
  return (
    <If when={props.count > 0}>
      <Card>
        <Heading>{`${TITLES[props.kind]} (${props.count.toLocaleString()})`}</Heading>
        <Each of={list()} key={(issue) => issue.key}>
          {(issue) => (
            <View class="border-b border-border pb-2">
              <Text class="text-[15px] text-card-foreground">{issue().path}</Text>
              <Text class="text-[13px] text-muted-foreground">{issue().reason}</Text>
            </View>
          )}
        </Each>
        <If when={list().length > 0 && list().length < props.count}>
          <View class="flex-row"><TextButton label="Show more" onPress={() => void load(list().at(-1)!.key)} /></View>
        </If>
      </Card>
    </If>
  );
}
