/** Brings one file from a source into the library: read and prepared here, its original copied by the Worker. */
import { MIMES, PART_SIZE, type SourceFile, type SourceType } from "../../src/shared";
import { ApiError, open, send } from "./http";
import type { Imported } from "./importer";
import { add, HASH_EDGE, FULL_HASH_LIMIT, hashFile, hashOfEnds, mimeOf, readMedia, readVideo, retry, sendParts, type Media } from "./ingest";

const nameOf = (file: SourceFile) => file.path.split("/").pop()!;
/** By name first: many tools store everything as the same type. */
const typeOf = (file: SourceFile) => mimeOf({ name: nameOf(file), type: "" }) ?? mimeOf({ name: nameOf(file), type: file.type });

export const supports = (file: SourceFile) => typeOf(file) !== null;

const read = (url: string, from?: number, to?: number): Promise<Blob> =>
  retry(async () => {
    const headers: HeadersInit = from === undefined ? {} : { range: `bytes=${from}-${to! - 1}` };
    const res = await open(url, { headers, cache: "no-store" });
    return res.blob().catch(() => {
      throw new Error("The connection broke while the file was being read");
    });
  });
const readEdges = async (url: string, size: number) =>
  [await read(url, 0, HASH_EDGE), await read(url, size - HASH_EDGE, size)] as const;

export async function bring(source: SourceType, file: SourceFile, stopped: () => boolean): Promise<Imported> {
  const mime = typeOf(file)!;
  const base = `/api/import/${source}`;
  const url = `${base}/file?${new URLSearchParams({ id: file.id, version: file.version, type: mime })}`;
  let hash: string;
  let media: Media;
  if (file.size > FULL_HASH_LIMIT && MIMES[mime]!.kind === "video") {
    // Too large to hold. Its ends say what it is and when it was recorded, and the picture is streamed.
    const [start, end] = await readEdges(url, file.size);
    hash = await hashOfEnds(file.size, start, end);
    // The desktop app hashes large files in full, so what it uploaded has to be compared another way.
    for (const twin of await send<{ id: string; trashed: boolean }[]>("GET", `/api/import/twins?size=${file.size}`)) {
      if ((await hashOfEnds(file.size, ...(await readEdges(`/media/${twin.id}/original`, file.size)))) !== hash) continue;
      return { status: twin.trashed ? "trashed" : "duplicate", photo: twin.id, hash, dateKnown: true };
    }
    media = await readVideo(Object.assign(new Blob([start, end]), { lastModified: file.modified }), url);
  } else {
    const whole = new File([await read(url)], nameOf(file), { type: mime, lastModified: file.modified });
    if (whole.size !== file.size) throw new Error("The file didn’t arrive whole");
    hash = await hashFile(whole);
    media = await readMedia(whole, mime);
  }

  const copy = (id: string, part?: { number: number; uploadId: string }) => {
    // Not worth another try, so it looks like a refusal.
    if (stopped()) throw new ApiError("Stopped", 499);
    return send("POST", `${base}/copy/${id}`, { id: file.id, version: file.version, part });
  };
  const result = await add({ hash, mime, filename: nameOf(file).slice(-255), size: file.size, ...media.meta }, media, (id) =>
    file.size <= PART_SIZE ? retry(() => copy(id)) : sendParts(id, file.size, (number, uploadId) => copy(id, { number, uploadId })));
  return {
    status: result.status,
    photo: result.status === "added" ? result.photo.id : result.id,
    hash,
    dateKnown: media.meta.dateKnown !== false,
  };
}
