// The shared text rules without zod (widget design §3.1): what `singleLine` and `multiLine`
// accept, as cleaning functions. A unit test checks every non-null output against the schemas.

const CONTROL = /\p{Cc}/gu;
const CONTROL_EXCEPT_NEWLINE_TAB = /[^\P{Cc}\n\t]/gu;
const BIDI = /[\u202A-\u202E\u2066-\u2069]/gu;
const SEPARATOR_LINE = /[\u2028\u2029]/gu;
const VISIBLE = /[^\p{Cf}\p{Z}]/u;

/** At most `max` UTF-16 units, never splitting a surrogate pair. */
function cut(value: string, max: number): string {
  if (value.length <= max) return value;
  let out = value.slice(0, max);
  const last = out.charCodeAt(out.length - 1);
  if (last >= 0xd800 && last <= 0xdbff) out = out.slice(0, -1);
  return out;
}

/** One line: controls and separators become spaces, bidi controls go; null when nothing is left. */
export function cleanSingleLine(value: string, max: number): string | null {
  const out = cut(
    value
      .toWellFormed()
      .replace(BIDI, "")
      .replace(CONTROL, " ")
      .replace(SEPARATOR_LINE, " ")
      .trim(),
    max,
  ).trim();
  return out.length > 0 && VISIBLE.test(out) ? out : null;
}

/** Text with line breaks and tabs kept; `\r\n` and `\r` become `\n`; null when nothing is left. */
export function cleanMultiLine(value: string, max: number): string | null {
  const out = cut(
    value
      .toWellFormed()
      .replace(/\r\n?/g, "\n")
      .replace(SEPARATOR_LINE, "\n")
      .replace(BIDI, "")
      .replace(CONTROL_EXCEPT_NEWLINE_TAB, "")
      .trim(),
    max,
  ).trim();
  return out.length > 0 && VISIBLE.test(out) ? out : null;
}
