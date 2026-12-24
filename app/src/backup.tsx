// Backing up the photos on this device, and making room by removing the ones that are safely stored.
import { computed, effect, Image, List, platform, signal, Text, View } from "nsh";
import { Progress, Switch } from "nsh/base";
import { AppSettings } from "nsh/mobile";
import { Device, type LocalItem } from "photoflare-native";

import { TRASH_DAYS } from "../../src/shared";
import {
  allowAccess, backUp, cleanable, cleanUp, confirmStored, device, entrySize, isDone, pause, pending, retryFailed, scan, setSettings, waiting,
} from "./device";
import { formatBytes, plural } from "./format";
import { askChoice, askConfirm, Button, EDGE_GAP, Heading, Hint, Icon, TextButton, toast } from "./ui";

const here = platform.desktop ? "this computer" : platform.idiom === "pad" ? "this tablet" : "this phone";
const EDGE = 104;

function CleanUp() {
  const busy = signal(false);
  const run = async () => {
    busy.set(true);
    try {
      const safe = await confirmStored(cleanable());
      if (!safe.length) return toast("The server couldn’t confirm any of them, so nothing was removed.");
      const size = formatBytes(safe.reduce((sum, item) => sum + entrySize(item), 0));
      const what = plural(safe.length, "item");
      let trash = true;
      if (platform.os === "android") {
        const how = await askChoice({
          title: `Remove ${what} (${size}) from ${here}?`,
          choices: [
            { id: "trash", label: "Move to the phone’s trash", note: "Frees space in 30 days" },
            { id: "delete", label: "Delete now", note: "Frees space now" },
          ],
        });
        if (!how) return;
        trash = how === "trash";
      } else {
        const sure = await askConfirm({
          title: `Remove ${what} (${size}) from ${here}?`,
          body:
            platform.os === "ios"
              ? "They stay in Photoflare. If you use iCloud Photos, they’re removed from iCloud and your other devices too. iOS keeps them in Recently Deleted for 30 days."
              : "They stay in Photoflare. The files go to the trash, so the space is free once you empty it.",
          confirm: `Remove ${what}`,
        });
        if (!sure) return;
      }
      const gone = await cleanUp(safe, trash);
      toast(gone.length ? `${plural(gone.length, "item")} removed from ${here}` : "Nothing was removed");
    } catch (err) {
      toast((err as Error).message);
    } finally {
      busy.set(false);
    }
  };
  return (
    <View class="gap-2.5 rounded-xl bg-card p-4">
      <Heading>Free up space</Heading>
      <Hint>
        {cleanable().length
          ? `${plural(cleanable().length, "item")} on ${here} ${cleanable().length === 1 ? "is" : "are"} backed up, ${formatBytes(cleanable().reduce((sum, item) => sum + entrySize(item), 0))} in all. Each one is checked with the server before it’s removed here.`
          : `Once photos are backed up, you can remove them from ${here} and still see them in Photoflare.`}
      </Hint>
      <View class="flex-row">
        <Button testID="clean" label={busy() ? "Checking…" : "Remove backed-up items"} disabled={busy() || !cleanable().length || !!device.running()} onPress={() => void run()} />
      </View>
    </View>
  );
}

function Folders() {
  const suggested = Device.defaultFolders();
  const add = async () => {
    const picked = await Device.pick(true);
    change([...new Set([...device.settings().folders, ...picked])]);
  };
  const change = (folders: string[]) => {
    pause();
    setSettings({ folders });
    void scan();
  };
  return (
    <View class="gap-2.5 rounded-xl bg-card p-4">
      <Heading>Folders</Heading>
      <Each of={device.settings().folders}>
        {(folder) => (
          <View class="flex-row items-center gap-3">
            <Text class="flex-1 text-[15px] text-card-foreground" style={{ numberOfLines: 1 }}>{folder()}</Text>
            <TextButton label="Remove" onPress={() => change(device.settings().folders.filter((f) => f !== folder()))} />
          </View>
        )}
      </Each>
      <If when={!device.settings().folders.length}>
        <Hint>Choose where your photos are. Folders inside them are included.</Hint>
      </If>
      <View class="flex-row flex-wrap gap-2">
        <Button label="Add folders" onPress={() => void add()} />
        <Each of={suggested.filter((f) => !device.settings().folders.includes(f))}>
          {(folder) => <Button testID="suggested" label={`Add ${folder().split(/[\\/]/).pop()}`} onPress={() => change([...device.settings().folders, folder()])} />}
        </Each>
      </View>
    </View>
  );
}

function Option(props: { label: string; checked: boolean; onChange: (on: boolean) => void }) {
  return (
    <Switch
      accessibilityLabel={props.label}
      checked={props.checked}
      onChange={(e) => props.onChange(e.checked)}
      class="min-h-11 flex-row-reverse items-center justify-between gap-3"
      trackClass="h-7 w-12 rounded-full bg-muted p-0.5 checked:bg-primary"
      thumbClass="h-6 w-6 rounded-full bg-white shadow checked:translate-x-5"
    >
      <Text class="flex-1 text-[15px] text-card-foreground">{props.label}</Text>
    </Switch>
  );
}

function Status() {
  const { running, scanning, scanned, items, failures, problem, settings } = device;
  const waits = () => pending().length - [...failures().keys()].filter((id) => pending().some((item) => item.id === id)).length;
  const text = () => {
    const now = running();
    if (now) return `Backing up ${Math.min(now.done + 1, now.total)} of ${now.total}`;
    if (!scanned()) return scanning() ? "Looking for photos…" : "";
    if (!items().length) return `No photos on ${here} yet`;
    if (waits() > 0) return `${plural(waits(), "item")} to back up`;
    return failures().size ? "Everything else is backed up" : "Everything is backed up";
  };
  const start = () => {
    setSettings({ auto: true });
    void backUp();
  };
  return (
    <View class="gap-2.5 rounded-xl bg-card p-4">
      <Text testID="backup-status" role="header" accessibilityLiveRegion="polite" class="text-lg font-semibold text-card-foreground">{text()}</Text>
      <If when={running()}>
        <Progress value={(running()!.done / running()!.total) * 100} accessibilityLabel="Backing up" trackClass="h-1.5 overflow-hidden rounded-full bg-muted" indicatorClass="h-1.5 rounded-full bg-primary" />
      </If>
      <If when={problem() || (waits() > 0 && waiting())}>
        <Hint>{problem() || waiting()}</Hint>
      </If>
      <If when={device.access() === "limited"}>
        <Hint>You’ve allowed only some photos. Allow all of them in Settings to back everything up.</Hint>
      </If>
      <View class="flex-row flex-wrap gap-2">
        <If when={running()}>
          <Button label="Pause" onPress={() => { setSettings({ auto: false }); pause(); }} />
        </If>
        <If when={!running() && waits() > 0 && !waiting()}>
          <Button testID="back-up" primary icon="upload" label="Back up now" onPress={start} />
        </If>
        <If when={device.access() === "limited"}>
          <Button label="Open Settings" onPress={() => void AppSettings.open()} />
        </If>
      </View>
      <Option label="Back up by itself while Photoflare is open" checked={settings().auto} onChange={(auto) => { setSettings({ auto }); if (!auto) pause(); }} />
      <If when={!platform.desktop}>
        <Option label="Only on Wi-Fi" checked={settings().wifiOnly} onChange={(wifiOnly) => { setSettings({ wifiOnly }); if (waiting()) pause(); }} />
      </If>
      <If when={failures().size > 0}>
        <View class="gap-1.5 pt-1">
          <Text class="text-[15px] font-semibold text-card-foreground">{`${plural(failures().size, "item")} couldn’t be backed up`}</Text>
          <Each of={[...failures()].slice(0, 5)} key={([id]) => id}>
            {(entry) => <Text class="text-[13px] text-muted-foreground">{`${items().find((i) => i.id === entry()[0])?.name || "Photo"}: ${entry()[1]}`}</Text>}
          </Each>
          <View class="flex-row"><TextButton label="Try again" onPress={retryFailed} /></View>
        </View>
      </If>
    </View>
  );
}

/** Pictures come from the device one by one, so each is asked for when its place is first seen. */
const thumbs = new Map<string, Promise<string>>();
function thumbOf(item: LocalItem): Promise<string> {
  const key = `${item.id}\n${item.rev}`;
  let made = thumbs.get(key);
  if (!made) {
    made = Device.thumbnail(item.id).catch(() => "");
    thumbs.set(key, made);
    if (thumbs.size > 400) thumbs.delete(thumbs.keys().next().value!);
  }
  return made;
}

function LocalTile(props: { item: LocalItem; size: number }) {
  const src = signal("");
  effect(() => {
    let live = true;
    src.set("");
    void thumbOf(props.item).then((uri) => live && src.set(uri));
    return () => {
      live = false;
    };
  });
  return (
    <View accessibilityLabel={`${props.item.name || "Photo"}, ${isDone(props.item) ? "backed up" : "not backed up"}`} class="overflow-hidden rounded-[3px] bg-muted" style={{ width: props.size, height: props.size }}>
      <If when={src()}>
        <Image src={src()} class="h-full w-full" />
      </If>
      <If when={isDone(props.item)}>
        <View class="absolute bottom-1 right-1 h-5 w-5 items-center justify-center rounded-full bg-primary">
          <Icon name="check" size={12} tone="primary-foreground" />
        </View>
      </If>
    </View>
  );
}

export function Backup(props: { width: number; bottom: number }) {
  const { access } = device;
  const columns = () => Math.max(3, Math.floor(props.width / (EDGE + 4)));
  const size = () => (props.width - (columns() - 1) * 4) / columns();
  const rows = computed(() => {
    const all = device.items();
    return Array.from({ length: Math.ceil(all.length / columns()) }, (_, i) => all.slice(i * columns(), (i + 1) * columns()));
  });
  return (
    <List
      testID="backup"
      each={rows()}
      estimatedItemSize={EDGE + 4}
      onRefresh={platform.desktop ? undefined : () => void scan()}
      refreshing={device.scanning()}
      contentStyle={{ paddingBottom: props.bottom, paddingRight: EDGE_GAP }}
      style={{ flex: 1, marginRight: -EDGE_GAP }}
      header={
        <View class="max-w-[640px] gap-3 pb-4 pt-2">
          <If when={platform.desktop}><Folders /></If>
          <If when={access() === "ask"}>
            <View class="gap-2.5 rounded-xl bg-card p-4">
              <Heading>{`Back up the photos on ${here}`}</Heading>
              <Hint>Photoflare needs to read your photo library, including where photos were taken, so nothing is lost when it uploads the originals.</Hint>
              <View class="flex-row"><Button testID="allow" primary label="Choose photos to allow" onPress={() => void allowAccess()} /></View>
            </View>
          </If>
          <If when={access() === "unavailable"}>
            <Hint>{platform.os === "android" ? "Backing up needs Android 11 or newer. You can still see your library here." : "Backing up isn’t available on this device."}</Hint>
          </If>
          <If when={access() === "denied"}>
            <View class="gap-2.5 rounded-xl bg-card p-4">
              <Heading>Photoflare can’t see your photos</Heading>
              <Hint>Allow photos, videos and their location in Settings, then come back.</Hint>
              <View class="flex-row gap-2">
                <Button primary label="Open Settings" onPress={() => void AppSettings.open()} />
                <Button label="Check again" onPress={() => void scan()} />
              </View>
            </View>
          </If>
          <If when={(access() === "full" || access() === "limited") && (!platform.desktop || device.settings().folders.length > 0)}>
            <Status />
            <CleanUp />
            <If when={device.items().length > 0}>
              <Hint>{`Backing up copies photos one way. Deleting one in Photoflare keeps it on ${here}, and it isn’t uploaded again while it’s in the trash (${TRASH_DAYS} days).`}</Hint>
            </If>
          </If>
        </View>
      }
    >
      {(row) => (
        <View class="flex-row" style={{ gap: 4, paddingBottom: 4 }}>
          <Each of={row()} key="index">{(item) => <LocalTile item={item()} size={size()} />}</Each>
        </View>
      )}
    </List>
  );
}
