// Sizes and counts as text (dashboard design §2.1: Intl, no library). Binary units under their
// everyday names, as file managers show them: 1 KB = 1024 bytes.

let whole: Intl.NumberFormat | null = null;
let oneDecimal: Intl.NumberFormat | null = null;

/** "1 204" style grouping of the reader's locale. */
export function count(n: number): string {
  whole ??= new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 });
  return whole.format(n);
}

/** "812 bytes", "212 KB", "3.4 MB", "1.2 GB". */
export function fileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "";
  if (bytes < 1024) return `${count(bytes)} ${bytes === 1 ? "byte" : "bytes"}`;
  oneDecimal ??= new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });
  const units = ["KB", "MB", "GB", "TB"] as const;
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  // One decimal below 10 ("3.4 MB"), whole numbers above ("212 KB").
  const text = value < 10 ? oneDecimal.format(value) : count(Math.round(value));
  return `${text} ${units[unit]}`;
}
