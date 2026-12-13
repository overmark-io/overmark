import { finder } from "@medv/finder";
import { cleanSingleLine } from "../core/text";

// The CSS selector of an anchor (widget design §5.4): `@medv/finder` restricted to names that
// survive a rebuild of the site, validated, with a positional fallback.

export const SELECTOR_MAX = 1000;

const GENERATED_PREFIX =
  /^(css-|sc-|jsx-|svelte-|astro-|ember|radix-|headlessui-|react-aria|mantine-|ng-|_ng|v-)/;
const CAMEL = /^[a-z]{3,}([A-Z][a-z]{2,})*$/;
const PASCAL = /^([A-Z][a-z]{2,})+$/;

/** An id or class name that a build is unlikely to change (§5.4 rules a–f). */
export function stableName(s: string): boolean {
  if (s.length < 2 || s.length > 48) return false;
  if (/[^A-Za-z0-9_-]/.test(s)) return false;
  if (/\d{3}/.test(s)) return false;
  if (GENERATED_PREFIX.test(s)) return false;
  for (const seg of s.split(/[-_]/)) {
    if (seg.length < 5) continue;
    if (/[A-Za-z]/.test(seg) && /\d/.test(seg)) return false;
    if (/[A-Z]/.test(seg.slice(1)) && !CAMEL.test(seg) && !PASCAL.test(seg)) return false;
  }
  return true;
}

const STATE_CLASSES = new Set([
  "active",
  "open",
  "closed",
  "show",
  "shown",
  "hidden",
  "visible",
  "hover",
  "focus",
  "focused",
  "selected",
  "current",
  "disabled",
  "loading",
  "expanded",
  "collapsed",
  "checked",
  "dark",
  "light",
]);

export function stableClass(s: string): boolean {
  return stableName(s) && !/^(is-|has-|js-)/.test(s) && !STATE_CLASSES.has(s);
}

const TEST_ATTRS = new Set(["data-testid", "data-test", "data-test-id", "data-cy", "data-qa"]);
const PLAIN_ATTRS = new Set(["name", "role", "type", "for"]);
const UNSAFE_VALUE = /["'\\\p{Cc}]/u;

export function stableAttr(name: string, value: string): boolean {
  if (TEST_ATTRS.has(name) || PLAIN_ATTRS.has(name)) {
    return value.length >= 1 && value.length <= 60 && !UNSAFE_VALUE.test(value);
  }
  if (name === "href") {
    return (
      (value.startsWith("/") || value.startsWith("#")) &&
      value.length <= 60 &&
      !value.includes("?") &&
      !/\d{3}/.test(value) &&
      !UNSAFE_VALUE.test(value)
    );
  }
  return false;
}

/** The selector selects exactly `el` and passes the API's single-line rule. */
export function validSelector(doc: Document, sel: string, el: Element): boolean {
  if (sel.length > SELECTOR_MAX || cleanSingleLine(sel, SELECTOR_MAX) !== sel) return false;
  try {
    const found = doc.querySelectorAll(sel);
    return found.length === 1 && found[0] === el;
  } catch {
    return false;
  }
}

const esc = (s: string) => (typeof CSS !== "undefined" && CSS.escape ? CSS.escape(s) : s);

/** `tag:nth-child(n)` up to the nearest stable id or `body` (§5.4 step 3). */
export function pathSelector(el: Element): string | null {
  const doc = el.ownerDocument;
  const parts: string[] = [];
  let cur: Element | null = el;
  while (cur) {
    if (cur === doc.body) {
      parts.unshift("body");
      break;
    }
    if (cur === doc.documentElement) {
      parts.unshift("html");
      break;
    }
    const id = cur.getAttribute("id");
    if (id && stableName(id) && cur !== el) {
      parts.unshift(`#${esc(id)}`);
      break;
    }
    const parent: Element | null = cur.parentElement;
    if (!parent) return null;
    const n = Array.prototype.indexOf.call(parent.children, cur) + 1;
    parts.unshift(`${esc(cur.localName)}:nth-child(${n})`);
    cur = parent;
  }
  const sel = parts.join(" > ");
  return validSelector(doc, sel, el) ? sel : null;
}

/** A test id or a stable id that is unique on the page: the most durable one-part selector. */
function direct(el: Element): string | null {
  const doc = el.ownerDocument;
  for (const name of TEST_ATTRS) {
    const value = el.getAttribute(name);
    if (value !== null && stableAttr(name, value)) {
      const sel = `[${name}="${esc(value)}"]`;
      if (validSelector(doc, sel, el)) return sel;
    }
  }
  const id = el.getAttribute("id");
  if (id && stableName(id)) {
    const sel = `#${esc(id)}`;
    if (validSelector(doc, sel, el)) return sel;
  }
  return null;
}

export function buildSelector(el: Element): string | null {
  const doc = el.ownerDocument;
  if (!doc.body) return null;
  const first = direct(el);
  if (first) return first;
  try {
    const sel = finder(el, {
      root: doc.body,
      idName: stableName,
      className: stableClass,
      attr: stableAttr,
      tagName: () => true,
      seedMinLength: 1,
      optimizedMinLength: 2,
      timeoutMs: 200,
      maxNumberOfPathChecks: 2000,
    });
    if (validSelector(doc, sel, el)) return sel;
  } catch {}
  return pathSelector(el);
}
