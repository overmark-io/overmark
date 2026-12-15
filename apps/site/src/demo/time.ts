// Times as the product shows them, copied so the demo reads the same:
// `widgetTime` is packages/widget/src/core/time.ts `relativeTime` (the widget's popover);
// `relativeTime`, `compactTime` and `fullDate` are apps/dashboard/src/lib/time.ts (the inbox).

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "now", "5 min", "2 h", "3 d", "12 Nov". */
export function widgetTime(t: number, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 60) return "now";
  if (s < 3600) return `${Math.floor(s / 60)} min`;
  if (s < 86_400) return `${Math.floor(s / 3600)} h`;
  if (s < 7 * 86_400) return `${Math.floor(s / 86_400)} d`;
  const d = new Date(t);
  return `${d.getDate()} ${MONTHS[d.getMonth()]}`;
}

const units: [Intl.RelativeTimeFormatUnit, number][] = [
  ["day", 24 * 3600],
  ["hour", 3600],
  ["minute", 60],
];
let rtf: Intl.RelativeTimeFormat | undefined;
let full: Intl.DateTimeFormat | undefined;

/** "just now", "3 minutes ago". */
export function relativeTime(t: number, now = Date.now()): string {
  const seconds = Math.round((t - now) / 1000);
  if (Math.abs(seconds) < 45) return "just now";
  rtf ??= new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });
  for (const [unit, size] of units) {
    if (Math.abs(seconds) >= size || unit === "minute")
      return rtf.format(Math.round(seconds / size), unit);
  }
  return "just now";
}

/** "now", "4m", "3h", "2d": a list row's meta line. */
export function compactTime(t: number, now = Date.now()): string {
  const seconds = Math.round((now - t) / 1000);
  if (seconds < 45) return "now";
  if (seconds >= 86_400) return `${Math.floor(seconds / 86_400)}d`;
  if (seconds >= 3600) return `${Math.floor(seconds / 3600)}h`;
  return `${Math.max(1, Math.round(seconds / 60))}m`;
}

/** "16 Dec 2026, 14:03". */
export function fullDate(t: number): string {
  full ??= new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
  return full.format(t);
}
