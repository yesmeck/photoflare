/** takenAt has no zone, so it is formatted as UTC to come out exactly as the camera wrote it. */
const asUtc = (takenAt: string) => new Date(`${takenAt}Z`);
const thisYear = new Date().getFullYear();

const dayShort = new Intl.DateTimeFormat(undefined, { timeZone: "UTC", weekday: "short", day: "numeric", month: "long" });
const dayLong = new Intl.DateTimeFormat(undefined, { timeZone: "UTC", weekday: "short", day: "numeric", month: "long", year: "numeric" });
const month = new Intl.DateTimeFormat(undefined, { timeZone: "UTC", month: "long", year: "numeric" });

export const formatDay = (takenAt: string) => {
  const date = asUtc(takenAt);
  return (date.getUTCFullYear() === thisYear ? dayShort : dayLong).format(date);
};
export const formatMonth = (yearMonth: string) => month.format(asUtc(`${yearMonth}-01T00:00:00`));

export function nextMonth(yearMonth: string): string {
  const [y = 0, m = 0] = yearMonth.split("-").map(Number);
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`;
}

export function formatBytes(bytes: number): string {
  const units = ["B", "KB", "MB", "GB", "TB"];
  const i = bytes > 0 ? Math.min(Math.floor(Math.log(bytes) / Math.log(1000)), units.length - 1) : 0;
  const n = bytes / 1000 ** i;
  return `${n.toFixed(i > 0 && n < 10 ? 1 : 0)} ${units[i]}`;
}

export function formatDuration(seconds: number): string {
  const s = Math.round(seconds);
  const h = Math.floor(s / 3600);
  const mm = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(mm).padStart(2, "0")}:${ss}` : `${mm}:${ss}`;
}

export const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;
