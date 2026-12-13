// Dates as text (dashboard design §2.1: Intl, no date library).

const units: [Intl.RelativeTimeFormatUnit, number][] = [
  ["year", 365 * 24 * 3600],
  ["month", 30 * 24 * 3600],
  ["week", 7 * 24 * 3600],
  ["day", 24 * 3600],
  ["hour", 3600],
  ["minute", 60],
];

let rtf: Intl.RelativeTimeFormat | null = null;
let full: Intl.DateTimeFormat | null = null;
let short: Intl.DateTimeFormat | null = null;

/** "3 minutes ago", "in 2 days", "just now". */
export function relativeTime(iso: string, now: number = Date.now()): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "";
  const seconds = Math.round((t - now) / 1000);
  if (Math.abs(seconds) < 45) return "just now";
  rtf ??= new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });
  for (const [unit, size] of units) {
    if (Math.abs(seconds) >= size || unit === "minute") {
      return rtf.format(Math.round(seconds / size), unit);
    }
  }
  return "just now";
}

/**
 * "now", "4m", "3h", "2d", "3w", "5mo", "1y": the relative time for a list row's meta line, where
 * the author's name needs the room (review S2). Future times fall back to `relativeTime`.
 */
export function compactTime(iso: string, now: number = Date.now()): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "";
  const seconds = Math.round((now - t) / 1000);
  if (seconds < -45) return relativeTime(iso, now);
  if (seconds < 45) return "now";
  const steps: [string, number][] = [
    ["y", 365 * 24 * 3600],
    ["mo", 30 * 24 * 3600],
    ["w", 7 * 24 * 3600],
    ["d", 24 * 3600],
    ["h", 3600],
  ];
  for (const [unit, size] of steps)
    if (seconds >= size) return `${Math.floor(seconds / size)}${unit}`;
  return `${Math.max(1, Math.round(seconds / 60))}m`;
}

/** "18 Nov 2026, 14:03". */
export function fullDate(iso: string): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "";
  full ??= new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
  return full.format(t);
}

/** "18 Nov 2026". */
export function shortDate(iso: string): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "";
  short ??= new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });
  return short.format(t);
}

let clock: Intl.DateTimeFormat | null = null;

/** "14:03:07": the time of day to the second, 24-hour, in the reader's zone. */
export function clockTime(iso: string): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "";
  clock ??= new Intl.DateTimeFormat("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
  return clock.format(t);
}
