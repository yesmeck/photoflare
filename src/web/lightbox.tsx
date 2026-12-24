import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import type { Photo, SharedPhoto } from "../shared";
import { mediaUrl } from "./api";
import { formatBytes, formatDay, plural } from "./format";
import { Icon, IconButton } from "./ui";

interface LightboxProps {
  photo: Pick<SharedPhoto, "id" | "kind" | "takenAt" | "description">;
  previous: (() => void) | null;
  next: (() => void) | null;
  onClose: () => void;
  onKey?: (key: string) => void;
  actions?: ReactNode;
  side?: ReactNode;
  children: ReactNode;
}

export function Lightbox({ photo, previous, next, onClose, onKey, actions, side, children }: LightboxProps) {
  const ref = useRef<HTMLDivElement>(null);
  const touch = useRef<{ x: number; y: number } | null>(null);

  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    ref.current?.focus();
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = "";
      before?.focus({ preventScroll: true });
    };
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      if (document.querySelector("dialog[open]") || e.ctrlKey || e.metaKey || e.altKey) return;
      if (target.matches("input, textarea")) {
        if (e.key === "Escape") target.blur();
        return;
      }
      if (e.key === "Escape") onClose();
      else if (e.key === "ArrowLeft" && !target.matches("video")) previous?.();
      else if (e.key === "ArrowRight" && !target.matches("video")) next?.();
      else onKey?.(e.key);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  });

  return (
    <div className="lightbox" role="dialog" aria-modal="true" aria-label={formatDay(photo.takenAt)} tabIndex={-1} ref={ref}>
      <header>
        <IconButton icon="close" label="Close" onClick={onClose} />
        <p>
          {formatDay(photo.takenAt)} <span>{photo.takenAt.slice(11, 16)}</span>
        </p>
        <div className="lightbox-actions">{actions}</div>
      </header>
      <div
        className="stage"
        onClick={(e) => e.target === e.currentTarget && onClose()}
        onTouchStart={(e) => {
          const t = e.touches[0]!;
          touch.current = e.touches.length === 1 ? { x: t.clientX, y: t.clientY } : null;
        }}
        onTouchEnd={(e) => {
          const start = touch.current;
          const end = e.changedTouches[0]!;
          if (!start || (e.target as HTMLElement).matches("video")) return;
          const dx = end.clientX - start.x;
          const dy = end.clientY - start.y;
          if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5) (dx > 0 ? previous : next)?.();
          else if (dy > 110 && dy > Math.abs(dx) * 1.5) onClose();
        }}
      >
        {children}
        {previous && <IconButton icon="left" label="Previous" className="step step-left" onClick={previous} />}
        {next && <IconButton icon="right" label="Next" className="step step-right" onClick={next} />}
      </div>
      {side}
    </div>
  );
}

/** Shows the thumbnail straight away and swaps in the sharp copy once it has loaded. */
export function Picture({ thumb, full, alt }: { thumb: string; full: string; alt: string }) {
  const [ready, setReady] = useState(false);
  return (
    <>
      {!ready && <img className="picture placeholder" src={thumb} alt="" />}
      <img className={ready ? "picture" : "picture pending"} src={full} alt={alt} onLoad={() => setReady(true)} />
    </>
  );
}

export function OwnerMedia({ photo }: { photo: Photo }) {
  if (photo.kind === "video") {
    return <video className="picture" src={mediaUrl(photo.id, "original")} poster={mediaUrl(photo.id, "preview")} controls autoPlay playsInline />;
  }
  // Previews are single frames, so an animated GIF has to come from the original.
  const variant = photo.mime === "image/gif" ? "original" : "preview";
  return <Picture thumb={mediaUrl(photo.id, "thumb")} full={mediaUrl(photo.id, variant)} alt={photo.description || photo.filename} />;
}

export function Details({ photo, allTags, onSave }: {
  photo: Photo; allTags: string[]; onSave: (patch: { description?: string; takenAt?: string; tags?: string[] }) => void;
}) {
  const addTag = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    const value = String(new FormData(form).get("tag")).trim().toLowerCase().replace(/\s+/g, " ");
    if (value && !photo.tags.includes(value)) onSave({ tags: [...photo.tags, value] });
    form.reset();
  };
  const facts: [string, ReactNode][] = [
    ["File", photo.filename],
    ["Size", `${photo.width} × ${photo.height}, ${formatBytes(photo.size)}`],
    ["Camera", photo.camera],
    ["Lens", photo.lens],
    ["Exposure", photo.exposure],
    [
      "Place",
      photo.lat !== null && photo.lon !== null && (
        <a href={`https://www.openstreetmap.org/?mlat=${photo.lat}&mlon=${photo.lon}#map=15/${photo.lat}/${photo.lon}`} target="_blank" rel="noreferrer">
          {photo.lat.toFixed(4)}, {photo.lon.toFixed(4)}
        </a>
      ),
    ],
  ];
  return (
    <aside className="details" aria-label="Details">
      <label className="field">
        <span>Description</span>
        <textarea
          defaultValue={photo.description}
          maxLength={2000}
          rows={3}
          placeholder="What’s happening here?"
          onBlur={(e) => e.target.value.trim() !== photo.description && onSave({ description: e.target.value.trim() })}
        />
      </label>
      <label className="field">
        <span>Taken</span>
        <input
          type="datetime-local"
          step={1}
          defaultValue={photo.takenAt}
          onBlur={(e) => {
            const value = e.target.value.length === 16 ? `${e.target.value}:00` : e.target.value.slice(0, 19);
            if (value && value !== photo.takenAt) onSave({ takenAt: value });
          }}
        />
      </label>
      <div className="field">
        <span>{photo.tags.length ? plural(photo.tags.length, "tag") : "Tags"}</span>
        {photo.tags.length > 0 && (
          <ul className="tags">
            {photo.tags.map((tag) => (
              <li key={tag}>
                {tag}
                <button type="button" aria-label={`Remove tag ${tag}`} onClick={() => onSave({ tags: photo.tags.filter((t) => t !== tag) })}>
                  <Icon name="close" />
                </button>
              </li>
            ))}
          </ul>
        )}
        <form onSubmit={addTag}>
          <input name="tag" placeholder="Add a tag" aria-label="Add a tag" maxLength={50} autoComplete="off" list="all-tags" enterKeyHint="done" />
          <datalist id="all-tags">{allTags.map((t) => <option key={t} value={t} />)}</datalist>
        </form>
      </div>
      <dl>
        {facts.map(([name, value]) => value && (
          <div key={name}>
            <dt>{name}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
    </aside>
  );
}
