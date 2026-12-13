// Redaction of console messages and sources (screenshots design §6.4, R-fixes 8 and 9): the
// widget's privacy promise, applied before anything leaves the browser. The server stores what
// it gets. Every rule runs in time linear in its input (bounded quantifiers where a match can
// start at many places), and the input is cut to `MAX_IN` first: a page that logs a 100 000
// character blob costs a few milliseconds, not seconds.

/** Query names that look like secrets: the page-URL list (comments design §8.3, C9). */
const SECRET_NAME =
  /(token|secret|passw|signature|auth|session|api_?key|nonce)|^(sig|code|jwt|otp|key|sid)$/i;

/** The words that make a field name secret-looking (owner, 2026-11-22). */
const WORDS =
  "passw|pwd|secret|token|api[_-]?key|auth(?!ors?\\b)|cookie|session|credential|private[_-]?key";
/**
 * Field names whose values are redacted in logged objects and in `name=value` / `name: value`
 * text. Narrower than the query list: `code` or `sig` in prose ("Error code: 500") stays
 * readable; `author` is not `auth`.
 */
export const SECRET_KEY = new RegExp(`${WORDS}|^(key|sid|jwt|otp)$`, "i");

/** Characters of a message or source looked at; the rest is dropped before any rule runs. */
export const MAX_IN = 2000;

const RULES: [RegExp, string | ((m: string, ...g: string[]) => string)][] = [
  // A fragment after an http(s) URL.
  [/(https?:\/\/[^\s#"'<>]{0,2000})#[^\s"'<>]*/gi, "$1"],
  // Secret-looking query values.
  [
    /([?&;])([^=&#\s"'<>]{1,100})=([^&#\s"'<>]*)/g,
    (m, sep, name, value) =>
      value && SECRET_NAME.test(decodeName(name)) ? `${sep}${name}=[redacted]` : m,
  ],
  [/\b(Bearer|Basic)\s+[\w~+/.=-]+/gi, "$1 [redacted]"],
  [/\beyJ[\w-]{1,4000}\.[\w-]{1,4000}\.[\w-]*/g, "[jwt]"],
  [
    /\b(?:om[gwkip]_[\w-]+|sk_(?:live|test)_\w+|gh[po]_\w+|xox[abpr]-[\w-]+|AKIA[0-9A-Z]{16})/g,
    "[redacted]",
  ],
  // `name=value` and `name: value` of a secret-looking name, in plain text and in printed
  // objects: at the start or after a space or punctuation, the name optionally quoted, the value
  // quoted or up to a separator. Other names are not matched, so they consume nothing.
  [
    new RegExp(
      `(^|[^\\w-])(["']?)([\\w-]{0,30}(?:${WORDS})[\\w-]{0,30}|key|sid|jwt|otp)\\2(\\s{0,3}[:=]\\s{0,3})("[^"\\n]{0,300}"?|'[^'\\n]{0,300}'?|[^\\s"',;&})\\]]+)`,
      "gi",
    ),
    (m, pre, q, name, sep, value) =>
      // Already redacted, or the scheme word the `Bearer`/`Basic` rule kept.
      value[0] === "[" || /^(bearer|basic)$/i.test(value)
        ? m
        : `${pre}${q}${name}${q}${sep}[redacted]`,
  ],
  [/[\w.+-]{1,64}@[\w-]{1,63}(?:\.[\w-]{1,63}){1,8}/g, "[email]"],
  [/\b[0-9a-f]{32,}\b/gi, "[redacted]"],
  // Base64 and base64url runs of 40 or more with digits and both cases (a long word, a kebab-case
  // name or a path stays: `/` ends a run). Matched as whole runs and tested once each.
  [
    /[\w+-]{40,}={0,2}/g,
    (m) => (/\d/.test(m) && /[A-Z]/.test(m) && /[a-z]/.test(m) ? "[redacted]" : m),
  ],
];

function decodeName(name: string): string {
  try {
    return decodeURIComponent(name);
  } catch {
    return name;
  }
}

/** Every rule over the whole of `text` (tests; the cut of `redact` aside). */
export function redactAll(text: string): string {
  let out = text;
  for (const [re, to] of RULES) out = out.replace(re, to as string);
  return out;
}

export const redact = (text: string): string =>
  redactAll(text.length > MAX_IN ? text.slice(0, MAX_IN) : text);
