import type { CommentAnchor } from "@overmark/shared";
import { isTagSnippet, snippetOf } from "./snippet";

// Re-attachment (widget design §6.2): selector, then XPath, then text. The stored strings only
// ever reach `querySelectorAll` and `document.evaluate`, inside try/catch; nothing is built into
// HTML or code from them.

export type Via = "selector" | "xpath" | "text";
export interface Resolved {
  el: Element;
  via: Via;
}

const TEXT_CANDIDATES = 2000;

/** The tag of the XPath's last step (`div[3]` → `div`, `*[local-name()="svg"][1]` → `svg`). */
export function lastStepTag(xpath: string): string | null {
  const last = xpath.split("/").pop() ?? "";
  const local = /^\*\[local-name\(\)="([A-Za-z][\w-]*)"\]/.exec(last);
  if (local) return local[1] ?? null;
  const plain = /^([A-Za-z][\w-]*)/.exec(last);
  return plain ? (plain[1] ?? null) : null;
}

/**
 * A selector or XPath match whose text differs is accepted (the comment is often about that
 * text), unless the text search finds exactly one other element with the stored text: then the
 * positional match has slid onto a neighbour (a banner was inserted above it) and the text wins.
 */
function accept(anchor: CommentAnchor, doc: Document, hit: Resolved): Resolved {
  if (isTagSnippet(anchor.textSnippet) || snippetOf(hit.el) === anchor.textSnippet) return hit;
  const byText = textMatch(anchor, doc);
  return byText && byText.el !== hit.el ? byText : hit;
}

export function resolveAnchor(anchor: CommentAnchor, doc: Document): Resolved | null {
  try {
    const found = doc.querySelectorAll(anchor.selector);
    if (found.length === 1 && found[0])
      return accept(anchor, doc, { el: found[0], via: "selector" });
    if (found.length > 1 && !isTagSnippet(anchor.textSnippet)) {
      const same = Array.from(found).filter((el) => snippetOf(el) === anchor.textSnippet);
      if (same.length === 1 && same[0]) return { el: same[0], via: "selector" };
    }
  } catch {}
  try {
    const r = doc.evaluate(anchor.xpath, doc, null, 9 /* FIRST_ORDERED_NODE_TYPE */, null);
    const node = r.singleNodeValue;
    if (node && node.nodeType === 1)
      return accept(anchor, doc, { el: node as Element, via: "xpath" });
  } catch {}
  return textMatch(anchor, doc);
}

function textMatch(anchor: CommentAnchor, doc: Document): Resolved | null {
  if (isTagSnippet(anchor.textSnippet)) return null;
  const tag = lastStepTag(anchor.xpath);
  if (!tag) return null;
  try {
    const all = doc.getElementsByTagName(tag);
    let match: Element | null = null;
    const n = Math.min(all.length, TEXT_CANDIDATES);
    for (let i = 0; i < n; i++) {
      const el = all[i] as Element;
      if (snippetOf(el) !== anchor.textSnippet) continue;
      if (match) return null;
      match = el;
    }
    return match ? { el: match, via: "text" } : null;
  } catch {
    return null;
  }
}
