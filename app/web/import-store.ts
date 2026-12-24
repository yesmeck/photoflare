/** Keeps an import's progress in this browser. Without it nothing gets lost: the library recognises what it has. */
import type { Counts, Done, ImportStore, Issue, Job } from "./importer";

const settled = <T>(request: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

let opening: Promise<IDBDatabase> | undefined;
const database = () =>
  (opening ??= new Promise((resolve, reject) => {
    const request = indexedDB.open("photoflare-import", 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore("state");
      request.result.createObjectStore("albums");
      request.result.createObjectStore("done", { keyPath: "key" });
      request.result.createObjectStore("issues", { keyPath: "key" }).createIndex("kind", ["kind", "key"]);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(new Error("This browser doesn’t let Photoflare keep track of an import. Is it a private window?"));
  }));

const read = async (name: string) => (await database()).transaction(name).objectStore(name);
async function write(names: string[], change: (store: (name: string) => IDBObjectStore) => void): Promise<void> {
  const transaction = (await database()).transaction(names, "readwrite");
  change((name) => transaction.objectStore(name));
  await new Promise<void>((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error ?? new Error("This browser is out of space to keep track of the import"));
  });
}

const ofKind = (kind: Issue["kind"], after = "") => IDBKeyRange.bound([kind, after], [kind, []], true);

export const importStore: ImportStore = {
  job: async () => ((await settled((await read("state")).get("job"))) as Job | undefined) ?? null,
  save: (job, result) =>
    write(["state", "done", "issues"], (store) => {
      store("state").put(job, "job");
      if (!result) return;
      if (result.done) store("done").put(result.done);
      if (result.issue) store("issues").put(result.issue);
      else store("issues").delete(result.key);
    }),
  done: async (key) => ((await settled((await read("done")).get(key))) as Done | undefined) ?? null,
  issues: async (kind, after, limit) => settled((await read("issues")).index("kind").getAll(ofKind(kind, after), limit)) as Promise<Issue[]>,
  async counts() {
    const index = (await read("issues")).index("kind");
    const [skipped, failed, date] = await Promise.all((["skipped", "failed", "date"] as const).map((kind) => settled(index.count(ofKind(kind)))));
    return { skipped, failed, date } as Counts;
  },
  clearIssues: () => write(["issues"], (store) => void store("issues").clear()),
  album: async (folder) => ((await settled((await read("albums")).get(folder))) as string | undefined) ?? null,
  saveAlbum: (folder, id) => write(["albums"], (store) => void store("albums").put(id, folder)),
};
