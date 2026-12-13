import { pageBackground } from "./plan";

// The clone hooks of a capture (screenshots design §4.4, §4.7): `filter` decides for each
// original node, `onCloneEachNode` fixes its clone. The library calls `filter(child)` right before
// cloning a child and `onCloneEachNode(clone)` after the child and its subtree are cloned, so a
// stack pairs them. Nothing on the page is changed: only clones are written to.

/** What a clone needs: masked, culled, moved out of fixed/sticky, or greyed out. */
type Kind = 0 | 1 | 2 | 3 | 4 | 5;
const KEEP = 0;
const MASK = 1;
const CULL = 2;
const FIX = 3;
const GREY = 4;
const FRAME = 5;

interface Item {
  el: Element;
  kind: Kind;
  rect?: DOMRect;
  /** FIX: the clone's absolute place. */
  top?: number;
  left?: number;
  /** FIX: a sticky element keeps its place in the flow (a spacer in its parent's clone). */
  sticky?: boolean;
}

export interface CloneOptions {
  host: Element;
  /** Viewport size and scroll position at pick time. */
  w: number;
  h: number;
  sx: number;
  sy: number;
  /** How far the page scrolled since the pick (rects are read now, the shot is of then). */
  dx: number;
  dy: number;
  /** `capture.maskInputs`. */
  mask: boolean;
}

export interface Hooks {
  filter(node: Node): boolean;
  onCloneEachNode(clone: Node): void;
  /** Set when a clone did not match its original: the capture must be dropped. */
  broken(): boolean;
}

export const MAX_ELEMENTS = 100_000;
/** Off-screen boxes further than this from the viewport are drawn empty (§4.4). */
const MARGIN = 100;
const SECRET_AUTOCOMPLETE =
  /\b(cc-number|cc-csc|cc-exp|cc-exp-month|cc-exp-year|one-time-code|current-password|new-password)\b/;
const NOT_A_VALUE = /^(button|submit|reset|checkbox|radio|range|color|image|hidden|file)$/;
const MASK_FILL = "repeating-linear-gradient(45deg,#c4c7cc 0 6px,#b0b4ba 6px 12px)";
const GREY_FILL = "#e4e6e9";
/** Culling changes nothing only where width and height apply and children do not shape others. */
const CULLABLE = /^(block|flex|grid|inline-block|inline-flex|inline-grid|flow-root|list-item)$/;
const CONTAINS = /paint|layout|strict|content/;

/** Fixed and sticky elements, their ancestors (never culled), and the element count. */
export function prepare(doc: Document, win: Window) {
  const fixed = new Set<Element>();
  const keep = new Set<Element>();
  let count = 0;
  const walker = doc.createTreeWalker(doc.documentElement, 1);
  for (let n = walker.currentNode as Element | null; n; n = walker.nextNode() as Element | null) {
    if (++count > MAX_ELEMENTS) return null;
    const p = win.getComputedStyle(n).position;
    if (p === "fixed" || p === "sticky") {
      fixed.add(n);
      for (let a = n.parentElement; a && !keep.has(a); a = a.parentElement) keep.add(a);
    }
  }
  return { fixed, keep, count };
}

/** True for a field whose value is always hidden, whatever the setting (§4.7). */
export function alwaysMasked(el: Element): boolean {
  if (el.closest("[data-overmark-mask]")) return true;
  if (el.tagName !== "INPUT") return false;
  const i = el as HTMLInputElement;
  return i.type === "password" || SECRET_AUTOCOMPLETE.test(i.getAttribute("autocomplete") ?? "");
}

/** A form field whose value `capture.maskInputs` hides. */
export function isValueField(el: Element): boolean {
  if (el.tagName === "TEXTAREA" || el.tagName === "SELECT") return true;
  return el.tagName === "INPUT" && !NOT_A_VALUE.test((el as HTMLInputElement).type);
}

const important = (s: CSSStyleDeclaration, k: string, v: string) =>
  s.setProperty(k, v, "important");
const px = (v: number) => `${Math.round(v * 100) / 100}px`;

function sized(s: CSSStyleDeclaration, r: DOMRect) {
  important(s, "width", px(r.width));
  important(s, "height", px(r.height));
  important(s, "min-width", "0");
  important(s, "min-height", "0");
  important(s, "box-sizing", "border-box");
}

export function createHooks(
  win: Window,
  prepared: { fixed: Set<Element>; keep: Set<Element> },
  o: CloneOptions,
): Hooks {
  const doc = win.document;
  const stack: Item[] = [];
  const seen = new WeakSet<Node>();
  /** Originals whose children are not drawn (masked or culled boxes). */
  const boxed = new WeakSet<Node>();
  /** Sticky clones waiting for their parent's clone, which gets a spacer in their place. */
  const spacers: [Element, Element, DOMRect][] = [];
  let bad = false;
  const frames = new WeakMap<Node, Item>();
  /** The frame's document fills the frame, with the colour its page canvas shows. */
  const frameLook = (c: HTMLElement, item: Item) => {
    const f = item.el as HTMLIFrameElement;
    const fd = f.contentDocument as Document;
    const fs = style(f);
    const s = c.style;
    sized(s, item.rect as DOMRect);
    important(s, "display", "block");
    important(s, "overflow", "hidden");
    important(s, "border", fs.border);
    important(s, "border-radius", fs.borderRadius);
    important(s, "background", pageBackground(fd, fd.defaultView ?? win));
  };

  const style = (el: Element) => (el.ownerDocument.defaultView ?? win).getComputedStyle(el);

  /**
   * Containing block of a fixed or sticky element turned absolute: where its padding box's origin
   * is on screen. A scrolled block's clone is not scrolled; the library moves its children by the
   * scroll instead, so the origin counts the scroll back in.
   */
  function anchorOf(el: Element): { top: number; left: number } {
    for (let a = el.parentElement; a && a !== doc.documentElement; a = a.parentElement) {
      const s = style(a);
      if (
        s.position !== "static" ||
        s.transform !== "none" ||
        s.filter !== "none" ||
        s.perspective !== "none" ||
        CONTAINS.test(s.contain) ||
        /transform|perspective|filter/.test(s.willChange)
      ) {
        const r = a.getBoundingClientRect();
        return {
          top: r.top + a.clientTop - a.scrollTop + o.dy,
          left: r.left + a.clientLeft - a.scrollLeft + o.dx,
        };
      }
    }
    // The root clone (translated by the scroll) is the containing block.
    return { top: -o.sy, left: -o.sx };
  }

  function decide(el: Element): Item | null {
    const own = el.ownerDocument === doc;
    if (alwaysMasked(el) || (o.mask && isValueField(el)))
      return { el, kind: MASK, rect: el.getBoundingClientRect() };
    const tag = el.tagName;
    if (tag === "OBJECT" || tag === "EMBED")
      return { el, kind: GREY, rect: el.getBoundingClientRect() };
    if (tag === "IFRAME") {
      let readable = false;
      try {
        readable = Boolean((el as HTMLIFrameElement).contentDocument?.documentElement);
      } catch {}
      // Readable: its document is cloned in its place, sized and coloured like the frame.
      return { el, kind: readable ? FRAME : GREY, rect: el.getBoundingClientRect() };
    }
    if (!own) return { el, kind: KEEP };
    if (prepared.fixed.has(el)) {
      const r = el.getBoundingClientRect();
      const off = r.bottom < 0 || r.top > o.h || r.right < 0 || r.left > o.w;
      const sticky = style(el).position === "sticky";
      // A fixed element out of view draws nothing and takes no room.
      if (off && !sticky) return null;
      if (!off) {
        const a = anchorOf(el);
        return { el, kind: FIX, rect: r, top: r.top - a.top, left: r.left - a.left, sticky };
      }
    }
    if (!prepared.keep.has(el) && !prepared.fixed.has(el)) {
      const r = el.getBoundingClientRect();
      const top = r.top + o.dy;
      const left = r.left + o.dx;
      if (
        (top + r.height < -MARGIN ||
          top > o.h + MARGIN ||
          left + r.width < -MARGIN ||
          left > o.w + MARGIN) &&
        CULLABLE.test(style(el).display) &&
        el.scrollHeight <= el.clientHeight + 1 &&
        el.scrollWidth <= el.clientWidth + 1
      )
        return { el, kind: CULL, rect: r };
    }
    return { el, kind: KEEP };
  }

  return {
    broken: () => bad,
    filter(node) {
      const parent = node.parentNode;
      if (parent && (boxed.has(parent) || boxed.has((parent as ShadowRoot).host ?? parent)))
        return false;
      if (node.nodeType !== 1) return true;
      const el = node as Element;
      if (el === o.host || el.hasAttribute("data-overmark")) return false;
      const tag = el.tagName;
      if (tag === "NOSCRIPT" || tag === "TEMPLATE") return false;
      // External sprites would be fetched and inserted as markup by the library (§4.5).
      if (tag.toLowerCase() === "use") {
        const href = el.getAttribute("href") ?? el.getAttribute("xlink:href") ?? "";
        if (!href.startsWith("#")) return false;
      }
      const item = decide(el);
      if (!item) return false;
      if (item.kind === MASK || item.kind === CULL || item.kind === GREY) boxed.add(el);
      stack.push(item);
      return true;
    },
    onCloneEachNode(clone) {
      if (seen.has(clone)) {
        // A same-origin frame's document clone comes twice: the library restyles it from the
        // `<iframe>` in between, so the frame's look is applied on the second call.
        const f = frames.get(clone);
        if (f) {
          frames.delete(clone);
          frameLook(clone as HTMLElement, f);
        }
        return;
      }
      seen.add(clone);
      // Spacers for sticky children, now that they hang in this clone.
      for (let i = spacers.length - 1; i >= 0; i--) {
        const [child, original, r] = spacers[i] as [Element, Element, DOMRect];
        if (child.parentNode !== clone) continue;
        spacers.splice(i, 1);
        const spacer = doc.createElement("div");
        const s = spacer.style;
        const cs = style(original);
        sized(s, r);
        s.setProperty("display", cs.display.startsWith("inline") ? "inline-block" : "block");
        s.setProperty("margin", cs.margin);
        s.setProperty("flex", "none");
        s.setProperty("visibility", "hidden");
        clone.insertBefore(spacer, child);
      }
      const item = stack.pop();
      // The page's scrolling element: the library moves its children by its scroll
      // (`restoreScrollPosition`, there for nested scrollers), but the root's own transform
      // already places the view; take that move back out.
      const original = item?.el ?? doc.documentElement;
      if (original === doc.scrollingElement) {
        const x = original.scrollLeft;
        const y = original.scrollTop;
        for (const child of (clone as Element).children) {
          const cs = (child as HTMLElement).style;
          if (!cs?.transform || (!x && !y)) continue;
          const m = new DOMMatrix(cs.transform);
          m.e += x;
          m.f += y;
          if (m.isIdentity) cs.removeProperty("transform");
          else cs.transform = m.toString();
        }
      }
      if (!item) return;
      const el = item.el;
      const name = clone.nodeName;
      // The pairing must hold: a mask applied to the wrong clone would leak a value.
      if (
        name !== el.nodeName &&
        !(el.tagName === "IFRAME" && name === "HTML") &&
        !(/^(CANVAS|VIDEO)$/.test(el.tagName) && /^(IMG|CANVAS|VIDEO)$/.test(name))
      ) {
        bad = true;
        return;
      }
      const c = clone as HTMLElement;
      const s = c.style;
      if (!s) return;
      const r = item.rect;
      // A canvas or video the library could not read (tainted) stays a grey box.
      if (item.kind === KEEP && /^(CANVAS|VIDEO)$/.test(name)) {
        important(s, "background", GREY_FILL);
        return;
      }
      // What was typed, not the default text (the library copies only the value attribute).
      if (item.kind === KEEP && name === "TEXTAREA")
        c.textContent = (el as HTMLTextAreaElement).value;
      if (!r) return;
      if (item.kind === FRAME) frames.set(clone, item);
      else if (item.kind === MASK) {
        sized(s, r);
        important(s, "background", MASK_FILL);
        important(s, "color", "transparent");
        important(s, "text-shadow", "none");
        c.removeAttribute("value");
        c.removeAttribute("placeholder");
        // The library carries `::before`/`::after` (`content: attr(…)` included) as a generated
        // class; the clone's own styles are inline, so the class only holds those (review R1).
        c.removeAttribute("class");
        c.replaceChildren();
      } else if (item.kind === CULL) {
        sized(s, r);
        c.replaceChildren();
      } else if (item.kind === GREY) {
        sized(s, r);
        important(s, "background", GREY_FILL);
        c.removeAttribute("src");
        c.removeAttribute("data");
        c.replaceChildren();
      } else if (item.kind === FIX) {
        important(s, "position", "absolute");
        important(s, "inset", "auto");
        important(s, "top", px(item.top ?? 0));
        important(s, "left", px(item.left ?? 0));
        sized(s, r);
        important(s, "margin", "0");
        important(s, "transform", "none");
        important(s, "translate", "none");
        if (item.sticky) spacers.push([c, el, r]);
      }
    },
  };
}
