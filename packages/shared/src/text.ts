import { z } from "zod";

// Text rules for every string the API takes (comments design §2.6). Refused means 400
// `validation`, never silently stripped.

/** Control characters (NUL, CR, LF, tabs, …); Postgres refuses NUL outright. */
const CONTROL = /\p{Cc}/u;
/** Control characters other than line feed and tab. */
const CONTROL_EXCEPT_NEWLINE_TAB = /[^\P{Cc}\n\t]/u;
/** Bidirectional embeddings, overrides and isolates (display spoofing). */
const BIDI = /[\u202A-\u202E\u2066-\u2069]/u;

/** Line and paragraph separators: line breaks that `\p{Cc}` does not cover (review L6). */
const SEPARATOR_LINE = /[\u2028\u2029]/u;
/** One character that is not a format character (zero-width, …) or a space separator. */
const VISIBLE = /[^\p{Cf}\p{Z}]/u;

const wellFormed = (value: string) => value.isWellFormed();
const noBidi = (value: string) => !BIDI.test(value);
const visible = (value: string) => VISIBLE.test(value);

/**
 * Trimmed, 1–max characters, no control character or line/paragraph separator, well-formed, no
 * bidi override, at least one visible character.
 */
export const singleLine = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine(wellFormed, { message: "must not contain unpaired surrogates" })
    .refine(noBidi, { message: "must not contain bidirectional control characters" })
    .refine((value) => !CONTROL.test(value), { message: "must not contain control characters" })
    .refine((value) => !SEPARATOR_LINE.test(value), { message: "must be a single line" })
    .refine(visible, { message: "must contain a visible character" });

/**
 * `\r\n` and `\r` become `\n`; then trimmed, 1–max characters, no control character except `\n`
 * and `\t`, well-formed, no bidi override, at least one visible character.
 */
export const multiLine = (max: number) =>
  z
    .string()
    .transform((value) => value.replace(/\r\n?/g, "\n").trim())
    .pipe(
      z
        .string()
        .min(1)
        .max(max)
        .refine(wellFormed, { message: "must not contain unpaired surrogates" })
        .refine(noBidi, { message: "must not contain bidirectional control characters" })
        .refine((value) => !CONTROL_EXCEPT_NEWLINE_TAB.test(value), {
          message: "must not contain control characters other than line breaks and tabs",
        })
        .refine(visible, { message: "must contain a visible character" }),
    );
