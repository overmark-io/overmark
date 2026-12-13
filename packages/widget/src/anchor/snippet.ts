// The text snippet of an anchor (widget design §5.3): the element's text, cleaned, at most 200
// characters; else an accessible-name attribute; else the literal `<tag>`. The same function
// builds the snippet when capturing and when matching (§6.2), so both sides agree.

export const SNIPPET_MAX = 200;
/** Text read from an element before cleaning; keeps huge containers cheap and stays stable. */
const RAW_MAX = 4000;
const WHITESPACE = /\s+/g;
const CONTROL_OR_BIDI = /[\p{Cc}\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/gu;
const VISIBLE = /[^\p{Cf}\p{Z}]/u;
const ATTRIBUTES = ["aria-label", "alt", "title", "placeholder"] as const;
const TAG_SNIPPET = /^<[a-z0-9-]+>$/;

/** Whitespace collapsed, controls and bidi controls removed, trimmed, cut to 200; "" if blank. */
export function cleanSnippet(raw: string): string {
  let s = raw.slice(0, RAW_MAX).replace(WHITESPACE, " ").replace(CONTROL_OR_BIDI, "").trim();
  if (s.length > SNIPPET_MAX) {
    s = s.slice(0, SNIPPET_MAX);
    const last = s.charCodeAt(s.length - 1);
    if (last >= 0xd800 && last <= 0xdbff) s = s.slice(0, -1);
    s = s.trimEnd();
  }
  s = s.toWellFormed();
  return VISIBLE.test(s) ? s : "";
}

export function snippetOf(el: Element): string {
  const text = cleanSnippet(el.textContent ?? "");
  if (text) return text;
  for (const name of ATTRIBUTES) {
    const value = el.getAttribute(name);
    if (value) {
      const cleaned = cleanSnippet(value);
      if (cleaned) return cleaned;
    }
  }
  return `<${el.localName.toLowerCase().replace(/[^a-z0-9-]/g, "")}>`;
}

/** A `<tag>` snippet says nothing about the text and is never used to match (§6.2). */
export const isTagSnippet = (snippet: string) => TAG_SNIPPET.test(snippet);
