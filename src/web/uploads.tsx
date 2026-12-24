import { useCallback, useEffect, useRef, useState } from "react";
import { bulk } from "./api";
import { plural } from "./format";
import { ingest, mimeOf } from "./ingest";
import { IconButton } from "./ui";

const CONCURRENCY = 3;

interface Job {
  file: File;
  albumId: string | null;
}
interface Failure extends Job {
  reason: string;
}
interface Progress {
  total: number;
  added: number;
  known: number;
  failures: Failure[];
}

const EMPTY: Progress = { total: 0, added: 0, known: 0, failures: [] };

export function useUploads(onBatch: () => void) {
  const [progress, setProgress] = useState<Progress>(EMPTY);
  const queue = useRef<Job[]>([]);
  const active = useRef(0);
  const refresh = useRef(onBatch);
  refresh.current = onBatch;

  const work = useCallback(async () => {
    active.current++;
    for (let job = queue.current.shift(); job; job = queue.current.shift()) {
      const { file, albumId } = job;
      try {
        const result = await ingest(file);
        const id = result.status === "added" ? result.photo.id : result.id;
        if (albumId) await bulk([id], { action: "album-add", albumId });
        const key = result.status === "duplicate" ? "known" : "added";
        setProgress((p) => ({ ...p, [key]: p[key] + 1 }));
      } catch (err) {
        const failure = { file, albumId, reason: (err as Error).message };
        setProgress((p) => ({ ...p, failures: [...p.failures, failure] }));
      }
    }
    if (--active.current === 0) refresh.current();
  }, []);

  const add = useCallback(
    (files: File[], albumId: string | null) => {
      const jobs = files.filter((f) => mimeOf(f) !== null).map((file) => ({ file, albumId }));
      // Folders are full of sidecars and .DS_Store; only complain when nothing at all was usable.
      const failures = jobs.length ? [] : files.slice(0, 5).map((file) => ({ file, albumId, reason: "This file type isn’t supported" }));
      if (!files.length) return;
      queue.current.push(...jobs);
      setProgress((p) => {
        const idle = p.total === p.added + p.known + p.failures.length;
        const base = idle ? EMPTY : p;
        return { ...base, total: base.total + jobs.length + failures.length, failures: [...base.failures, ...failures] };
      });
      while (active.current < Math.min(CONCURRENCY, active.current + queue.current.length)) void work();
    },
    [work],
  );

  const done = progress.added + progress.known + progress.failures.length;
  const running = done < progress.total;

  useEffect(() => {
    if (!running) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [running]);

  const retry = () => {
    const { failures } = progress;
    setProgress(EMPTY);
    for (const f of failures) add([f.file], f.albumId);
  };

  return { progress, done, running, add, retry, dismiss: () => setProgress(EMPTY) };
}

export function UploadPanel({ uploads }: { uploads: ReturnType<typeof useUploads> }) {
  const { progress, done, running, retry, dismiss } = uploads;
  if (progress.total === 0) return null;
  const { added, known, failures, total } = progress;
  const outcome = [
    added > 0 && `${plural(added, "item")} added`,
    known > 0 && `${known} already in your library`,
    failures.length > 0 && `${failures.length} failed`,
  ].filter(Boolean);
  return (
    <section className="upload-panel" aria-live="polite" aria-label="Uploads">
      <header>
        <strong>{running ? `Uploading ${Math.min(done + 1, total)} of ${total}` : outcome.join(", ")}</strong>
        {!running && <IconButton icon="close" label="Dismiss" onClick={dismiss} />}
      </header>
      {running && <progress value={done} max={total} />}
      {failures.length > 0 && (
        <>
          <ul>
            {failures.map((f, i) => (
              <li key={i}>
                <span>{f.file.name}</span> {f.reason}
              </li>
            ))}
          </ul>
          {!running && <button type="button" className="button" onClick={retry}>Try again</button>}
        </>
      )}
    </section>
  );
}
