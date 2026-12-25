// Keeping an installed app current. A new version's code comes as a signed package, which runs from the next start.
// Only when that isn't enough (new native code) does the whole app have to be replaced. A browser always has the latest.
import { effect, lifecycle, openUrl, platform, signal, Storage, Text, untracked, View } from "nsh";
import { isAvailable as canRestart } from "nsh/desktop";
import {
  checkForPackage, checkForUpdate, downloadPackage, downloadUpdate, installAndRestart, restartToPackage, runningPackage, shellInfo, type AppUpdate,
} from "nsh/updater";

import { restarting } from "./device";
import { isWeb } from "./route";
import { Button, IconButton } from "./ui";

const HOURS = 6;
/** On iPhones and iPads, only Apple hands out new versions. */
const canUpdate = !isWeb && platform.os !== "ios";

/** The version whose code is downloaded and runs from the next start. */
const ready = signal<string | null>(null);
/** A newer app than the one installed. */
const newer = signal<AppUpdate | null>(null);
/** A version whose code didn't start here. The one before runs instead. */
const broken = signal<string | null>(null);
/** What is going on right now; the updater does one thing at a time. */
const doing = signal<"check" | "install" | null>(null);
const progress = signal<number | null>(null);
const problem = signal("");
const dismissed = signal(false);
let checkedAt = 0;
/** The whole app that was fetched but not installed yet. */
let fetched = "";

/** `null` where an app doesn’t update itself: in a development run, and in one that somebody built for themselves. */
export const appVersion = () => !canUpdate ? null : runningPackage()?.version ?? shellInfo().version ?? null;
export const updates = { ready, newer, doing, problem };

/** New code may call native code that only a newer app has, and NSH doesn't check that. So a release that changes
    native code raises one of the first two numbers of the version, and code only goes to apps that share both. */
const fits = (version: string) => {
  const line = (v: string) => v.split(".").slice(0, 2).join(".");
  return line(version) === line(shellInfo().version ?? "");
};

async function run(what: "check" | "install", work: () => Promise<void>) {
  if (doing()) return;
  doing.set(what);
  problem.set("");
  try {
    await work();
  } catch (err) {
    console.warn(`update ${what} failed:`, err);
    problem.set(what === "check" ? "Couldn’t check for updates. Try again later." : `The update couldn’t be installed: ${(err as Error).message}`);
  } finally {
    doing.set(null);
    progress.set(null);
  }
}

/** The version whose code was downloaded last. NSH goes back to the one before if it doesn't start, but doesn't say so. */
const DOWNLOADED = "update";

/** `asked`: somebody pressed the button, so a version that didn't start gets another chance. */
export const check = (asked = false) =>
  run("check", async () => {
    checkedAt = Date.now();
    fetched = "";
    broken.set(null);
    let refused: unknown = null;
    try {
      const found = await checkForPackage();
      if (found && fits(found.version) && found.version !== ready()) {
        // Downloaded before, and yet not what runs. Without this, every other start would fail until the next version.
        if (!asked && (await Storage.getItem(DOWNLOADED)) === found.version) {
          broken.set(found.version);
          newer.set(null);
          return;
        }
        await downloadPackage();
        await Storage.setItem(DOWNLOADED, found.version);
        ready.set(found.version);
      }
    } catch (err) {
      // An app that can't run the new code may still be able to replace itself.
      refused = err;
    }
    // After the package, so an app whose code is about to be current isn't told to replace itself too.
    newer.set(ready() ? null : await checkForUpdate());
    if (refused && !newer()) throw refused;
  });

/** Nothing may start that the restart would cut short. If it fails, the app goes on as before. */
async function restart(how: () => Promise<void>) {
  restarting.set(true);
  try {
    await how();
  } finally {
    restarting.set(false);
  }
}

const install = (busy: () => boolean) =>
  run("install", async () => {
    if (ready()) return restart(restartToPackage);
    const update = newer();
    if (!update) return;
    if (!update.canInstall) return openUrl(update.url).then(() => {});
    if (fetched !== update.version) {
      await downloadUpdate(({ received, total }) => progress.set(total ? Math.floor((received / total) * 100) : null));
      fetched = update.version;
    }
    // A backup may have started during the download. The button comes back when it is done.
    if (!busy()) await restart(installAndRestart);
  });

/** Looks at the start, and whenever the app is in use and hasn't looked for a while. Belongs to a component. */
export function followUpdates() {
  if (!canUpdate) return;
  const look = () => void (Date.now() - checkedAt > HOURS * 3_600_000 && check());
  effect(() => {
    const active = lifecycle() === "active";
    untracked(() => active && look());
  });
  setInterval(look, 3_600_000);
}

const installLabel = () =>
  doing() === "install" ? (progress() === null ? "Installing…" : `Downloading ${progress()}%`) : ready() ? "Restart" : newer()?.canInstall ? "Install and restart" : "Download";

/** `busy`: something a restart would cut short. */
export function InstallButton(props: { busy: boolean }) {
  return (
    <If when={ready() ? canRestart : newer()}>
      <Button testID="update" label={installLabel()} disabled={doing() !== null || (props.busy && (ready() !== null || newer()?.canInstall === true))} onPress={() => void install(() => props.busy)} />
    </If>
  );
}

/** Says so when there is something to do. A phone runs a package from its next start by itself. */
export function UpdateNotice(props: { busy: boolean }) {
  const shown = () => !dismissed() && (ready() !== null ? canRestart : newer() !== null && !newer()!.shell);
  return (
    <If when={shown()}>
      <View testID="update-notice" accessibilityLiveRegion="polite" class="mb-2 flex-row flex-wrap items-center gap-x-3 gap-y-1 rounded-lg bg-muted py-1 pl-3.5 pr-1">
        <View class="min-w-[180px] flex-1 py-1.5">
          <Text class="text-[15px] font-semibold text-foreground">{`Photoflare ${ready() ?? newer()?.version ?? ""} is ${ready() ? "ready" : "available"}`}</Text>
          <Text class="text-[13px] text-muted-foreground">
            {problem() || (props.busy ? "Install it once your photos are uploaded." : ready() ? "Restart to use it, or it starts next time you open the app." : "This one replaces the whole app. Your settings stay.")}
          </Text>
        </View>
        <InstallButton busy={props.busy} />
        <IconButton icon="close" label="Not now" onPress={() => dismissed.set(true)} />
      </View>
    </If>
  );
}

export const updateStatus = () => {
  if (problem()) return problem();
  if (doing() === "check") return "Checking for updates…";
  if (broken()) return `Version ${broken()} didn’t start, so you still have the one before.`;
  if (ready()) return `Version ${ready()} is downloaded and starts next time you open the app.`;
  if (newer()?.shell) return "You have the latest version. You can also replace the whole app, but you don’t have to.";
  if (newer()) return `Version ${newer()!.version} is available.`;
  return checkedAt ? "You have the latest version." : "";
};
