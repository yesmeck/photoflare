import { useEffect, useRef, useState, type FormEvent, type MouseEvent, type ReactNode } from "react";
import { navigate } from "./hooks";

const PATHS = {
  library: "M3 5h10v8H3zM15 5h6v8h-6zM3 15h6v4H3zM11 15h10v4H11z",
  heart: "M12 20s-7.5-4.6-7.5-10.2A4.3 4.3 0 0 1 12 7.2a4.3 4.3 0 0 1 7.5 2.6C19.5 15.4 12 20 12 20z",
  video: "M3 6h12v12H3zM15 10.5l6-3.5v10l-6-3.5",
  album: "M4 8h16v12H4zM6.5 5h11M9 2h6",
  trash: "M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5M14 11v5",
  upload: "M12 16V4M7 9l5-5 5 5M4 16v4h16v-4",
  search: "M10.5 4a6.5 6.5 0 1 1 0 13 6.5 6.5 0 0 1 0-13zM15.5 15.5L21 21",
  close: "M5 5l14 14M19 5L5 19",
  check: "M5 12.5l4.5 4.5L19 7.5",
  left: "M15 4l-8 8 8 8",
  right: "M9 4l8 8-8 8",
  info: "M12 3a9 9 0 1 1 0 18 9 9 0 0 1 0-18zM12 11v6M12 7.5v.5",
  download: "M12 4v12M7 11l5 5 5-5M4 20h16",
  restore: "M4 5v5h5M4.5 10a8 8 0 1 1-.5 4",
  link: "M10 14a4 4 0 0 0 6 0l3-3a4 4 0 0 0-6-6l-1 1M14 10a4 4 0 0 0-6 0l-3 3a4 4 0 0 0 6 6l1-1",
  tag: "M3 12V4h8l10 10-8 8zM7.5 8v.5",
  play: "M8 5l11 7-11 7z",
  person: "M12 4a4 4 0 1 1 0 8 4 4 0 0 1 0-8zM4 21c0-4.5 3.5-6.5 8-6.5s8 2 8 6.5",
} as const;

export type IconName = keyof typeof PATHS;

export const Icon = ({ name, filled = false }: { name: IconName; filled?: boolean }) => (
  <svg className="icon" viewBox="0 0 24 24" aria-hidden="true" fill={filled ? "currentColor" : "none"}>
    <path d={PATHS[name]} />
  </svg>
);

export function IconButton({ icon, label, filled, ...rest }: {
  icon: IconName; label: string; filled?: boolean; onClick: () => void; disabled?: boolean; pressed?: boolean; className?: string;
}) {
  const { pressed, className = "", ...button } = rest;
  return (
    <button type="button" className={`icon-button ${className}`} aria-label={label} title={label} aria-pressed={pressed} {...button}>
      <Icon name={icon} filled={filled} />
    </button>
  );
}

/** In-app navigation that still behaves like a link (middle-click, copy address). */
export function Link({ to, className, current, label, children }: {
  to: string; className?: string; current?: boolean; label?: string; children: ReactNode;
}) {
  const onClick = (e: MouseEvent) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
    e.preventDefault();
    navigate(to);
    window.scrollTo(0, 0);
  };
  return (
    <a href={to} className={className} aria-current={current ? "page" : undefined} aria-label={label} title={label} onClick={onClick}>
      {children}
    </a>
  );
}

export function Dialog({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    ref.current?.showModal();
  }, []);
  return (
    <dialog
      ref={ref}
      aria-label={title}
      onClose={onClose}
      onClick={(e) => e.target === ref.current && onClose()}
      onKeyDown={(e) => e.stopPropagation()}
    >
      <div className="dialog-body">
        <h2>{title}</h2>
        {children}
      </div>
    </dialog>
  );
}

export function TextDialog({ title, label, initial = "", submit, suggestions, maxLength = 100, onSubmit, onClose }: {
  title: string; label: string; initial?: string; submit: string; suggestions?: string[]; maxLength?: number;
  onSubmit: (value: string) => void; onClose: () => void;
}) {
  const save = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const value = String(new FormData(e.currentTarget).get("value")).trim();
    if (value) onSubmit(value);
  };
  return (
    <Dialog title={title} onClose={onClose}>
      <form onSubmit={save}>
        <label className="field">
          <span>{label}</span>
          <input name="value" defaultValue={initial} required maxLength={maxLength} autoFocus autoComplete="off" list="suggestions" />
        </label>
        <datalist id="suggestions">{suggestions?.map((s) => <option key={s} value={s} />)}</datalist>
        <div className="dialog-actions">
          <button type="button" className="button" onClick={onClose}>Cancel</button>
          <button className="button primary">{submit}</button>
        </div>
      </form>
    </Dialog>
  );
}

/** A link to hand to someone. */
export function CopyDialog({ title, body, value, onClose, secondary }: {
  title: string; body: string; value: string; onClose: () => void; secondary?: ReactNode;
}) {
  const [state, setState] = useState("Copy link");
  const copy = () => navigator.clipboard.writeText(value).then(() => setState("Copied"), () => setState("Select it and copy"));
  return (
    <Dialog title={title} onClose={onClose}>
      <p>{body}</p>
      <input readOnly value={value} aria-label="Link" onFocus={(e) => e.target.select()} />
      <div className="dialog-actions">
        {secondary ?? <button type="button" className="button" onClick={onClose}>Done</button>}
        <button type="button" className="button primary" onClick={() => void copy()}>{state}</button>
      </div>
    </Dialog>
  );
}

export function ConfirmDialog({ title, body, confirm, onConfirm, onClose }: {
  title: string; body: string; confirm: string; onConfirm: () => void; onClose: () => void;
}) {
  return (
    <Dialog title={title} onClose={onClose}>
      <p>{body}</p>
      <div className="dialog-actions">
        <button type="button" className="button" onClick={onClose} autoFocus>Cancel</button>
        <button type="button" className="button danger" onClick={onConfirm}>{confirm}</button>
      </div>
    </Dialog>
  );
}
