/** What the app asks of the browser it runs in: passkeys, passwords, and reading the files people hand it. */
import { bring, supports } from "./bring";
import { send } from "./http";
import { createImporter, type Issue, type State } from "./importer";
import { importStore } from "./import-store";
import { ACCEPT, filesFromDrop, ingest, lookAt, mimeOf, readPlace } from "./ingest";
import { addPasskey, confirmPasskey, signIn } from "./passkey";
import { removePassword, setPassword, signInWithPassword } from "./passwords";

interface Player {
  hostEvent(name: string, payload: unknown): void;
}
interface FileRef {
  ref: string;
  name: string;
  supported: boolean;
}

/** The app only gets a file's name and a reference; the bytes stay here. Kept until uploaded, so a failure can be retried. */
const files = new Map<string, File>();
const keep = (list: File[]): FileRef[] =>
  list.map((file) => {
    const ref = crypto.randomUUID();
    const supported = mimeOf(file) !== null;
    if (supported) files.set(ref, file);
    return { ref, name: file.name, supported };
  });

function pick(): Promise<FileRef[]> {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.multiple = true;
    input.accept = ACCEPT;
    input.id = "file-picker";
    input.hidden = true;
    const finish = (list: File[]) => {
      input.remove();
      resolve(keep(list));
    };
    input.addEventListener("change", () => finish([...(input.files ?? [])]));
    input.addEventListener("cancel", () => finish([]));
    document.getElementById("file-picker")?.remove();
    document.body.append(input);
    input.click();
  });
}

async function upload({ ref }: { ref: string }) {
  const file = files.get(ref);
  if (!file) throw new Error("Choose this file again");
  const result = await ingest(file);
  files.delete(ref);
  return { id: result.status === "added" ? result.photo.id : result.id, duplicate: result.status === "duplicate" };
}

function download(url: string) {
  const link = document.createElement("a");
  link.href = url;
  link.download = "";
  link.click();
}

let busy = false;

let importChanged = (_state: State) => {};
const importer = createImporter({
  store: importStore,
  send,
  supports,
  bring,
  alone: (run) =>
    navigator.locks.request("photoflare-import", { ifAvailable: true }, async (lock) => {
      if (lock) await run();
      return lock !== null;
    }),
  changed: (state) => importChanged(state),
});

const functions = new Map<string, (args: never) => unknown>([
  ["page", () => ({ origin: location.origin, hover: !matchMedia("(pointer: coarse)").matches })],
  ["back", () => history.back()],
  // Not `openUrl`: a new tab opened after a wait is blocked as a pop-up.
  ["visit", (url: string) => location.assign(url)],
  ["passkey.signIn", signIn],
  ["passkey.add", (invite: Parameters<typeof addPasskey>[0] | null) => addPasskey(invite ?? undefined)],
  ["passkey.confirm", confirmPasskey],
  ["password.signIn", signInWithPassword],
  ["password.set", setPassword],
  ["password.remove", removePassword],
  ["files.pick", pick],
  ["files.upload", upload],
  ["files.fingerprint", lookAt],
  ["download", download],
  ["place.read", readPlace],
  ["import.state", importer.state],
  ["import.check", ({ source, folders }: { source: string; folders: string[] }) => importer.check(source, folders)],
  ["import.start", ({ albums }: { albums: boolean }) => importer.start(albums)],
  ["import.continue", importer.carryOn],
  ["import.retry", importer.retry],
  ["import.stop", importer.stop],
  ["import.issues", ({ kind, after }: { kind: Issue["kind"]; after: string }) => importer.issues(kind, after)],
  ["busy", (on: boolean) => void (busy = on)],
]);

/**
 * About one start in 250, Chrome cancels every request of the frame NSH runs the app in (seen with NSH 0.9.0 and
 * Chrome 159), and the page says the app could not be loaded. Loading it again works, so do that once.
 */
function retryFailedStart() {
  const status = document.getElementById("status");
  if (!status) return;
  new MutationObserver(() => {
    if (!status.textContent?.includes("could not be loaded")) return;
    const last = Number(sessionStorage.getItem("retried-start"));
    if (Date.now() - last < 30_000) return;
    sessionStorage.setItem("retried-start", String(Date.now()));
    location.reload();
  }).observe(status, { childList: true, subtree: true, characterData: true });
}

function followPage(player: Player) {
  retryFailedStart();
  addEventListener("beforeunload", (e) => (busy || importer.busy()) && e.preventDefault());
  importChanged = (state) => player.hostEvent("import.change", state);
  let depth = 0;
  const over = (on: boolean) => player.hostEvent("files.drag", on);
  const carriesFiles = (e: DragEvent) => e.dataTransfer?.types.includes("Files") ?? false;
  // Caught before the app's own views, which couldn't open a dropped folder.
  const listen = (name: "dragenter" | "dragover" | "dragleave" | "drop", run: (e: DragEvent) => void) =>
    addEventListener(name, (e) => {
      if (!carriesFiles(e)) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      run(e);
    }, { capture: true });
  listen("dragenter", () => depth++ === 0 && over(true));
  listen("dragover", () => {});
  listen("dragleave", () => --depth <= 0 && ((depth = 0), over(false)));
  listen("drop", (e) => {
    depth = 0;
    over(false);
    void filesFromDrop(e.dataTransfer!).then((list) => player.hostEvent("files.drop", keep(list)));
  });
}

export function createHost(player: Player) {
  // `nsh test` loads this without a page.
  if (typeof document !== "undefined") followPage(player);
  return {
    call(name: string, args: unknown) {
      const run = functions.get(name);
      if (!run) throw new Error(`no host function ${name}`);
      return run(args as never);
    },
  };
}
