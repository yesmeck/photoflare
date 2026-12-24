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
  remove: "M12 3a9 9 0 1 1 0 18 9 9 0 0 1 0-18zM8 12h8",
  person: "M12 4a4 4 0 1 1 0 8 4 4 0 0 1 0-8zM4 21c0-4.5 3.5-6.5 8-6.5s8 2 8 6.5",
  device: "M7 2.5h10v19H7zM11 18.5h2",
  calendar: "M4 6h16v14H4zM4 10h16M8 3v5M16 3v5",
  clock: "M12 3a9 9 0 1 1 0 18 9 9 0 0 1 0-18zM12 7v5.5l3.5 2",
  pin: "M12 21s-6.5-6-6.5-11.2a6.5 6.5 0 0 1 13 0C18.5 15 12 21 12 21zM12 7.5a2.3 2.3 0 1 1 0 4.6 2.3 2.3 0 0 1 0-4.6z",
  plus: "M12 5v14M5 12h14",
  minus: "M5 12h14",
  fit: "M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5",
  copies: "M8 8h12v12H8zM16 8V4H4v12h4",
  open: "M10 5H5v14h14v-5M14 4h6v6M20 4l-9 9",
} as const;

export type IconName = keyof typeof PATHS;

const cache = new Map<string, string>();

/** A one-colour drawing; the image that shows it gives the colour. */
export function iconSource(name: IconName, filled: boolean): string {
  const key = `${name}${filled ? "+" : ""}`;
  let source = cache.get(key);
  if (!source) {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="${filled ? "#000" : "none"}" stroke="#000" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="${PATHS[name]}"/></svg>`;
    source = `data:image/svg+xml,${encodeURIComponent(svg)}`;
    cache.set(key, source);
  }
  return source;
}
