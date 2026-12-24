import { useEffect, useMemo, useRef, type MouseEvent } from "react";
import type { Month, SharedPhoto } from "../shared";
import { formatDay, formatDuration, formatMonth, nextMonth, plural } from "./format";
import { Icon } from "./ui";

/** The part of a photo the grid needs; owner photos and shared photos both have it. */
export type GridPhoto = Pick<SharedPhoto, "id" | "kind" | "width" | "height" | "takenAt"> & {
  favorite?: boolean;
  duration?: number | null;
};

interface GridProps {
  photos: GridPhoto[];
  src: (id: string) => string;
  onOpen: (id: string) => void;
  selected?: ReadonlySet<string>;
  onSelect?: (ids: string[], on: boolean) => void;
  hasMore: boolean;
  loadMore: () => void;
}

export function Grid({ photos, src, onOpen, selected, onSelect, hasMore, loadMore }: GridProps) {
  const days = useMemo(() => {
    const groups: { day: string; photos: GridPhoto[] }[] = [];
    for (const photo of photos) {
      const day = photo.takenAt.slice(0, 10);
      if (groups.at(-1)?.day !== day) groups.push({ day, photos: [] });
      groups.at(-1)!.photos.push(photo);
    }
    return groups;
  }, [photos]);

  const anchor = useRef<string | null>(null);
  const selecting = (selected?.size ?? 0) > 0;

  const toggle = (id: string, range: boolean) => {
    const on = !selected?.has(id);
    const from = range ? photos.findIndex((p) => p.id === anchor.current) : -1;
    const to = photos.findIndex((p) => p.id === id);
    anchor.current = id;
    onSelect?.(from < 0 ? [id] : photos.slice(Math.min(from, to), Math.max(from, to) + 1).map((p) => p.id), on || from >= 0);
  };

  return (
    <div className={selecting ? "grid selecting" : "grid"}>
      {days.map((group) => {
        const all = group.photos.every((p) => selected?.has(p.id));
        return (
          <section key={group.day} className="day">
            <h2>
              {formatDay(group.photos[0]!.takenAt)}
              {onSelect && (
                <button type="button" className="day-select" onClick={() => onSelect(group.photos.map((p) => p.id), !all)}>
                  {all ? "Deselect" : "Select"}
                </button>
              )}
            </h2>
            <div className="row">
              {group.photos.map((photo) => (
                <Tile
                  key={photo.id}
                  photo={photo}
                  src={src(photo.id)}
                  selected={selected?.has(photo.id) ?? false}
                  onClick={(e) => (selecting ? toggle(photo.id, e.shiftKey) : onOpen(photo.id))}
                  onCheck={onSelect && ((e) => toggle(photo.id, e.shiftKey))}
                />
              ))}
            </div>
          </section>
        );
      })}
      {hasMore && <Sentinel key={photos.length} onVisible={loadMore} />}
    </div>
  );
}

function Tile({ photo, src, selected, onClick, onCheck }: {
    photo: GridPhoto; src: string; selected: boolean; onClick: (e: MouseEvent) => void; onCheck?: (e: MouseEvent) => void;
  }) {
    // Panoramas and tall screenshots are cropped so they can't take over a row.
    const ratio = Math.min(Math.max(photo.width / photo.height, 0.6), 2.6);
    const label = `${photo.kind === "video" ? "Video" : "Photo"} from ${formatDay(photo.takenAt)}, ${photo.takenAt.slice(11, 16)}`;
    return (
      <div className={selected ? "tile selected" : "tile"} style={{ "--ratio": ratio }}>
        <button type="button" className="tile-open" onClick={onClick} aria-label={label}>
          <img src={src} alt="" loading="lazy" decoding="async" />
        </button>
        {onCheck && (
          <button type="button" className="tile-check" role="checkbox" aria-checked={selected} aria-label={`Select ${label}`} onClick={onCheck}>
            <Icon name="check" />
          </button>
        )}
        {photo.kind === "video" && (
          <span className="tile-badge">
            <Icon name="play" filled />
            {photo.duration ? formatDuration(photo.duration) : null}
          </span>
        )}
        {photo.favorite && <span className="tile-heart"><Icon name="heart" filled /></span>}
      </div>
    );
  }

function Sentinel({ onVisible }: { onVisible: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const latest = useRef(onVisible);
  latest.current = onVisible;
  useEffect(() => {
    const observer = new IntersectionObserver((entries) => entries.some((e) => e.isIntersecting) && latest.current(), {
      rootMargin: "1500px",
    });
    observer.observe(ref.current!);
    return () => observer.disconnect();
  }, []);
  return <div ref={ref} className="sentinel">Loading more…</div>;
}

/** The library's shape over time: one bar per month, as long as that month is full. */
export function Timeline({ months, before, onJump }: { months: Month[]; before: string | null; onJump: (before: string | null) => void }) {
  const max = Math.max(...months.map((m) => m.count));
  return (
    <nav className="timeline" aria-label="Jump to a month">
      {months.map((m, i) => {
        const year = m.month.slice(0, 4);
        const target = nextMonth(m.month);
        return (
          <div key={m.month}>
            {months[i - 1]?.month.slice(0, 4) !== year && <span className="timeline-year">{year}</span>}
            <button
              type="button"
              aria-current={before === target || undefined}
              aria-label={`${formatMonth(m.month)}, ${plural(m.count, "item")}`}
              title={`${formatMonth(m.month)} · ${m.count}`}
              onClick={() => onJump(i === 0 ? null : target)}
            >
              <span style={{ width: `${Math.max(12, Math.sqrt(m.count / max) * 100)}%` }} />
            </button>
          </div>
        );
      })}
    </nav>
  );
}
