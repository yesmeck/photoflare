// Files someone hands to the app: chosen or dropped in a browser, or on a desktop.
import { batch, host, platform, signal, Text, View } from "nsh";
import { Progress } from "nsh/base";
import { Device } from "photoflare-native";

import { bulk, connection } from "./api";
import { plural } from "./format";
import { isWeb } from "./route";
import { Button, IconButton, isWide } from "./ui";

const CONCURRENCY = 3;
/** Phones back their library up instead of being handed files. */
export const canUpload = isWeb || platform.desktop;

/** A file by a name its keeper knows: the page's code in a browser, a path elsewhere. */
export interface FileRef { ref: string; name: string; supported: boolean }
interface Job { file: FileRef; albumId: string | null }
interface Failure extends Job { reason: string }

export type Uploads = ReturnType<typeof createUploads>;

export function createUploads(onBatch: () => void, currentAlbum: () => string | null) {
  const total = signal(0);
  const added = signal(0);
  const known = signal(0);
  const failures = signal<Failure[]>([]);
  const dragging = signal(false);
  const queue: Job[] = [];
  let active = 0;

  const done = () => added() + known() + failures().length;
  const running = () => done() < total();
  const reset = () =>
    batch(() => {
      total.set(0);
      added.set(0);
      known.set(0);
      failures.set([]);
    });

  const sendOne = async (file: FileRef): Promise<{ id: string; duplicate: boolean }> => {
    if (isWeb) return (await host.call("files.upload", { ref: file.ref }, { timeout: 0 })) as { id: string; duplicate: boolean };
    const to = connection()!;
    const up = await Device.upload(to.server, to.token, file.ref);
    // Handing it over again says it's wanted after all.
    if (up.trashed) await bulk([up.id], { action: "restore" });
    return { id: up.id, duplicate: up.duplicate && !up.trashed };
  };

  const work = async () => {
    active++;
    for (let job = queue.shift(); job; job = queue.shift()) {
      const { file, albumId } = job;
      try {
        const { id, duplicate } = await sendOne(file);
        if (albumId) await bulk([id], { action: "album-add", albumId });
        (duplicate ? known : added).update((n) => n + 1);
      } catch (err) {
        failures.set([...failures(), { file, albumId, reason: (err as Error).message }]);
      }
    }
    if (--active > 0) return;
    if (isWeb) host.post("busy", false);
    onBatch();
  };

  const add = (files: FileRef[], albumId = currentAlbum()) => {
    if (!files.length) return;
    const jobs = files.filter((f) => f.supported).map((file) => ({ file, albumId }));
    // Folders are full of sidecars and .DS_Store; only complain when nothing at all was usable.
    const refused = jobs.length ? [] : files.slice(0, 5).map((file) => ({ file, albumId, reason: "This file type isn’t supported" }));
    batch(() => {
      if (!running()) reset();
      total.update((n) => n + jobs.length + refused.length);
      failures.set([...failures(), ...refused]);
    });
    queue.push(...jobs);
    if (isWeb && jobs.length) host.post("busy", true);
    for (let n = active; n < Math.min(CONCURRENCY, active + queue.length); n++) void work();
  };

  /** Files and everything photographic inside folders. */
  const addPaths = async (paths: string[]) => {
    const found = await Device.list(paths);
    if (found.length) add(found.map((item) => ({ ref: item.id, name: item.name, supported: true })));
    else add(paths.map((path) => ({ ref: path, name: path.split(/[\\/]/).pop() ?? path, supported: false })));
  };

  const pick = async () => {
    if (isWeb) add((await host.call("files.pick", null, { timeout: 0 })) as unknown as FileRef[]);
    else await addPaths(await Device.pick(false));
  };
  const drop = (uris: string[]) => {
    dragging.set(false);
    // A browser's files come through the page's code, which can read folders.
    if (!isWeb) void addPaths(uris.map((uri) => decodeURIComponent(new URL(uri).pathname).replace(/^\/([A-Za-z]:)/, "$1")));
  };
  if (isWeb) {
    host.on("files.drop", (files) => {
      dragging.set(false);
      add(files as unknown as FileRef[]);
    });
    host.on("files.drag", (over) => dragging.set(over as boolean));
  }

  const retry = () => {
    const again = failures();
    reset();
    for (const f of again) add([f.file], f.albumId);
  };

  return { total, added, known, failures, dragging, done, running, reset, retry, pick, drop };
}

export function UploadPanel(props: { uploads: Uploads }) {
  const { total, added, known, failures, done, running, reset, retry } = props.uploads;
  const outcome = () =>
    [
      added() > 0 && `${plural(added(), "item")} added`,
      known() > 0 && `${known()} already in your library`,
      failures().length > 0 && `${failures().length} failed`,
    ].filter(Boolean).join(", ");
  return (
    <If when={total() > 0}>
      <View
        testID="uploads"
        accessibilityLabel="Uploads"
        class="absolute right-4 w-[340px] max-w-[92%] gap-2.5 rounded-xl border border-border bg-card p-3.5 shadow-xl"
        style={{ bottom: isWide() ? 16 : 76, zIndex: 10 }}
      >
        <View class="flex-row items-center gap-2">
          <Text accessibilityLiveRegion="polite" class="flex-1 text-[15px] font-semibold text-card-foreground">
            {running() ? `Uploading ${Math.min(done() + 1, total())} of ${total()}` : outcome()}
          </Text>
          <If when={!running()}>
            <IconButton icon="close" label="Dismiss" onPress={reset} />
          </If>
        </View>
        <If when={running()}>
          <Progress value={(done() / total()) * 100} accessibilityLabel="Uploading" trackClass="h-1.5 overflow-hidden rounded-full bg-muted" indicatorClass="h-1.5 rounded-full bg-primary" />
        </If>
        <Each of={failures().slice(0, 6)}>
          {(f) => (
            <Text class="text-[13px] text-muted-foreground">
              <Text class="font-semibold text-card-foreground">{f().file.name}</Text>
              {`  ${f().reason}`}
            </Text>
          )}
        </Each>
        <If when={failures().length > 0 && !running()}>
          <Button label="Try again" onPress={retry} />
        </If>
      </View>
    </If>
  );
}
