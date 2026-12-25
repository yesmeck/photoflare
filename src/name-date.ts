/**
 * The date in a file's name, for files that don't say themselves when they were taken: "IMG_20190501_123456.jpg".
 * Only patterns that can hardly mean anything else count, and only full dates that exist and have been.
 */

const DATE = String.raw`(\d{4})(\d{2})(\d{2})`;
const TIME = String.raw`(\d{2})(\d{2})(\d{2})(?:\d{3})?(?!\d)`;
const PATTERNS = [
  // 20190501_123456, IMG20190501123456, PXL_20190501_123456789
  new RegExp(String.raw`(?<!\d)${DATE}[-_ T]?${TIME}`, "gi"),
  // IMG-20190501-WA0001, WP_20140501_001
  new RegExp(String.raw`(?<![a-z\d])(?:IMG|VID|PXL|MVIMG|PANO|WP|Screenshot)[-_ ]${DATE}(?!\d)`, "gi"),
  // Nothing but the date
  new RegExp(String.raw`^${DATE}(?: ?\(\d+\))?$`, "g"),
  // 2019-05-01, Screenshot_2019-05-01-12-34-56, Screenshot 2019-05-01 at 1.34.56 PM, signal-2019-05-01-123456
  /(?<![a-z\d]|\d[-_.])(\d{4})([-_.])(\d{2})\2(\d{2})(?!\d|[-_.](?:19|20)\d{2}[-_.])(?:(?:[-_ T]| at )(\d{1,2})([-_.:h]?)(\d{2})\6m?(\d{2})(?!\d)(?:\s?([ap])m\b)?)?/gi,
];

const pad = (n: number) => String(n).padStart(2, "0");

function real(year: string, month: string, day: string, hour: number, minute: string, second: string, now: number): string | null {
  const iso = `${year}-${month}-${day}T${pad(hour)}:${minute}:${second}`;
  const time = Date.parse(`${iso}Z`);
  // A day's leeway, because the name has no time zone.
  return Number(year) >= 1900 && time < now + 86_400_000 && new Date(time).toISOString().startsWith(iso) ? iso : null;
}

/** `YYYY-MM-DDTHH:MM:SS`, at noon when the name only has the day. Null without a date, or with several different ones. */
export function nameDate(filename: string, now = Date.now()): string | null {
  const name = filename.replace(/\.[a-z\d]{1,5}$/i, "");
  const [joined, prefixed, bare, separated] = PATTERNS as [RegExp, RegExp, RegExp, RegExp];
  const found: (string | null)[] = [];
  for (const [, y, m, d, hh, mm, ss] of name.matchAll(joined)) found.push(Number(y) >= 1990 ? real(y!, m!, d!, Number(hh), mm!, ss!, now) : null);
  for (const pattern of [prefixed, bare]) {
    for (const [, y, m, d] of found.length ? [] : name.matchAll(pattern)) found.push(Number(y) >= 1990 ? real(y!, m!, d!, 12, "00", "00", now) : null);
  }
  for (const [, y, , m, d, hh, , mm, ss, half] of name.matchAll(separated)) {
    let hour = hh === undefined ? 12 : Number(hh);
    if (half) hour = hour < 1 || hour > 12 ? 99 : (hour % 12) + (half.toLowerCase() === "p" ? 12 : 0);
    found.push(real(y!, m!, d!, hour, mm ?? "00", ss ?? "00", now));
  }
  const [first = null, ...others] = found;
  return others.every((other) => other === first) ? first : null;
}
