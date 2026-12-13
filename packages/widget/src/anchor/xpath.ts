import { cleanSingleLine } from "../core/text";
import { stableName } from "./selector";

// The XPath of an anchor (widget design §5.5): positional steps up to the nearest stable id or
// `/html`, shortened from the top when it is too long.

export const XPATH_MAX = 1000;
const HTML_NS = "http://www.w3.org/1999/xhtml";

function step(el: Element): string {
  const parent = el.parentElement;
  let n = 1;
  if (parent) {
    for (const sib of Array.from(parent.children)) {
      if (sib === el) break;
      if (sib.localName === el.localName && sib.namespaceURI === el.namespaceURI) n++;
    }
  }
  const name =
    el.namespaceURI === HTML_NS || el.namespaceURI === null
      ? el.localName.toLowerCase()
      : `*[local-name()="${el.localName}"]`;
  return `${name}[${n}]`;
}

/**
 * Exactly one node matches, and it is `el`. `onError` is the answer when the engine cannot
 * evaluate the expression at all (jsdom lacks `local-name()`).
 */
export function selectsOnly(doc: Document, xpath: string, el: Element, onError = false): boolean {
  try {
    const r = doc.evaluate(xpath, doc, null, 7 /* ORDERED_NODE_SNAPSHOT_TYPE */, null);
    return r.snapshotLength === 1 && r.snapshotItem(0) === el;
  } catch {
    return onError;
  }
}

export function buildXPath(el: Element): string | null {
  const doc = el.ownerDocument;
  const steps: string[] = [];
  let head = "";
  let cur: Element | null = el;
  while (cur) {
    if (cur === doc.documentElement) {
      head = "/html";
      break;
    }
    const id = cur.getAttribute("id");
    if (id && stableName(id)) {
      head = `//*[@id="${id}"]`;
      break;
    }
    steps.unshift(step(cur));
    cur = cur.parentElement;
  }
  if (!head) return null;
  const full = [head, ...steps].join("/");
  if (full.length <= XPATH_MAX) {
    // Positional from a root that is unique (`/html`) or meant to be (a stable id), so it selects
    // only `el` by construction; the check catches a duplicated id.
    return cleanSingleLine(full, XPATH_MAX) === full && selectsOnly(doc, full, el, true)
      ? full
      : null;
  }
  for (let k = 1; k < steps.length; k++) {
    const candidate = `//${steps.slice(k).join("/")}`;
    if (candidate.length > XPATH_MAX) continue;
    return selectsOnly(doc, candidate, el) ? candidate : null;
  }
  return null;
}
