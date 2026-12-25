/** Brings one file from a source into the library: read and prepared here, its original copied by the Worker. */
import { MIMES, PART_SIZE, type SourceFile } from "../../src/shared";
import { ApiError, open, send } from "./http";
import type { Imported } from "./importer";
import { add, HASH_EDGE, FULL_HASH_LIMIT, hashFile, hashOfEnds, mimeOf, readMedia, readVideo, retry, sendParts, type Media } from "./ingest";

const nameOf = (file: SourceFile) => file.path.split("/").pop()!;
/** By name first: many tools store everything as the same type. */
const typeOf = (file: SourceFile) => mimeOf({ name: nameOf(file), type: "" }) ?? mimeOf({ name: nameOf(file), type: file.type ?? "" });

export const supports = (file: SourceFile) => typeOf(file) !== null;

/** What is in the file, and the time the server says it has: some sources can't tell while listing. */
const read = (url: string, from?: number, to?: number): Promise<{ data: Blob; headers: Headers }> =>
  retry(async () => {
    const headers: HeadersInit = from === undefined ? {} : { range: `bytes=${from}-${to! - 1}` };
    const res = await open(url, { headers, cache: "no-store" });
    const data = await res.blob().catch(() => {
      throw new Error("The connection broke while the file was being read");
    });
    return { data, headers: res.headers };
  });
const readEdges = async (url: string, size: number) => {
  const { data: start, headers } = await read(url, 0, HASH_EDGE);
  return { start, end: (await read(url, size - HASH_EDGE, size)).data, headers };
};
const timeIn = (headers: Headers) => ({ modified: Number(headers.get("x-file-time")), ownTime: headers.get("x-file-time-own") === "1" });

export async function bring(source: string, file: SourceFile, stopped: () => boolean): Promise<Imported> {
  const mime = typeOf(file)!;
  const base = `/api/import/${encodeURIComponent(source)}`;
  const url = `${base}/file?${new URLSearchParams({ id: file.id, version: file.version, type: mime })}`;
  let hash: string;
  let media: Media;
  let time: Pick<SourceFile, "modified" | "ownTime">;
  if (file.size > FULL_HASH_LIMIT && MIMES[mime]!.kind === "video") {
    // Too large to hold. Its ends say what it is and when it was recorded, and the picture is streamed.
    const { start, end, headers } = await readEdges(url, file.size);
    time = timeIn(headers);
    hash = await hashOfEnds(file.size, start, end);
    // The desktop app hashes large files in full, so what it uploaded has to be compared another way.
    for (const twin of await send<{ id: string; trashed: boolean }[]>("GET", `/api/import/twins?size=${file.size}`)) {
      const other = await readEdges(`/media/${twin.id}/original`, file.size);
      if ((await hashOfEnds(file.size, other.start, other.end)) !== hash) continue;
      return { status: twin.trashed ? "trashed" : "duplicate", photo: twin.id, hash, dateKnown: true, ...time };
    }
    media = await readVideo(Object.assign(new Blob([start, end]), { lastModified: time.modified }), url);
  } else {
    const { data, headers } = await read(url);
    time = timeIn(headers);
    const whole = new File([data], nameOf(file), { type: mime, lastModified: time.modified });
    if (whole.size !== file.size) throw new Error("The file didn’t arrive whole");
    hash = await hashFile(whole);
    media = await readMedia(whole, mime);
  }

  const copy = (id: string, part?: { number: number; uploadId: string }) => {
    // Not worth another try, so it looks like a refusal.
    if (stopped()) throw new ApiError("Stopped", 499);
    return send("POST", `${base}/copy/${id}`, { id: file.id, version: file.version, part });
  };
  const result = await add({ hash, mime, filename: nameOf(file).slice(-255), size: file.size, ...media.meta, onlyStored: !time.ownTime }, media, (id) =>
    file.size <= PART_SIZE ? retry(() => copy(id)) : sendParts(id, file.size, (number, uploadId) => copy(id, { number, uploadId })));
  return {
    status: result.status,
    photo: result.status === "added" ? result.photo.id : result.id,
    hash,
    dateKnown: media.meta.dateKnown !== false,
    ...time,
  };
}
