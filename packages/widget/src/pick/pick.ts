import type { Pick } from "../anchor/capture";
import { snippetOf } from "../anchor/snippet";
import { toLocal, viewOf } from "../ui/frame";

// Pick mode (widget design §5.1). A transparent overlay in our layer takes every pointer event;
// `window` capture listeners stop the page from ever seeing them, find the element underneath
// with `elementsFromPoint`, and move the outline. The page still scrolls under the overlay.

const STOPPED = [
  "pointerdown",
  "pointerup",
  "mousedown",
  "mouseup",
  "click",
  "dblclick",
  "contextmenu",
  "touchstart",
  "touchend",
  "auxclick",
] as const;

export interface PickHandlers {
  /** An element was chosen (pointer or keyboard). */
  onPick(pick: Pick): void;
  /** Enter with nothing outlined, or the hint bar's Whole page. */
  onWholePage(): void;
  onCancel(): void;
}

export interface PickParts {
  overlay: HTMLElement;
  outline: HTMLElement;
  chip: HTMLElement;
}

/** The element a selector on `document` can address under a point (iframe, shadow host, svg). */
export function targetAt(doc: Document, host: Element, x: number, y: number): Element | null {
  let el: Element | null = null;
  for (const e of doc.elementsFromPoint(x, y)) {
    // WebKit may list nodes inside our shadow root, not retargeted to the host: skip them.
    if (e !== host && e.getRootNode() === doc) {
      el = e;
      break;
    }
  }
  return el ? normalizeTarget(doc, el) : null;
}

export function normalizeTarget(doc: Document, el: Element): Element {
  let out = el;
  // Inside an <svg>: the outermost svg.
  for (let p: Element | null = out; p; p = p.parentElement) if (p.localName === "svg") out = p;
  if (out === doc.documentElement) return doc.body ?? out;
  return out;
}

/** `el` scrolls on that axis and has room left in the direction of `d`. */
const room = (overflow: string, pos: number, size: number, client: number, d: number) =>
  /auto|scroll|overlay/.test(overflow) && (d > 0 ? pos + client < size - 1 : d < 0 && pos > 0);

const canScroll = (win: Window, el: Element, dx: number, dy: number) => {
  const cs = win.getComputedStyle(el);
  return (
    room(cs.overflowY, el.scrollTop, el.scrollHeight, el.clientHeight, dy) ||
    room(cs.overflowX, el.scrollLeft, el.scrollWidth, el.clientWidth, dx)
  );
};

export interface PickMode {
  stop(): void;
}

export function startPick(
  win: Window & typeof globalThis,
  host: Element,
  parts: PickParts,
  handlers: PickHandlers,
): PickMode {
  const doc = win.document;
  const raf = win.requestAnimationFrame.bind(win);
  let outlined: Element | null = null;
  let point: { x: number; y: number } | null = null;
  let pendingMove: { x: number; y: number } | null = null;
  let frame = 0;
  let stopped = false;

  const inOverlay = (e: Event) => e.composedPath().includes(parts.overlay);

  const draw = () => {
    frame = 0;
    if (pendingMove) {
      outlined = targetAt(doc, host, pendingMove.x, pendingMove.y);
      point = pendingMove;
      pendingMove = null;
    }
    const { outline, chip } = parts;
    if (!outlined?.isConnected) {
      outline.style.setProperty("visibility", "hidden");
      return;
    }
    const r = outlined.getBoundingClientRect();
    // From the page's coordinates into the root's (the visual viewport, `ui/frame.ts`).
    const v = viewOf(win);
    const at = toLocal(v, r.left, r.top);
    outline.style.setProperty("visibility", "visible");
    outline.style.setProperty(
      "transform",
      `translate3d(${Math.round(at.x)}px, ${Math.round(at.y)}px, 0)`,
    );
    outline.style.setProperty("width", `${Math.max(0, Math.round(r.width * v.s))}px`);
    outline.style.setProperty("height", `${Math.max(0, Math.round(r.height * v.s))}px`);
    const chars = [...snippetOf(outlined)];
    chip.textContent =
      chars[0] === "<"
        ? outlined.localName
        : `${outlined.localName} · “${chars.slice(0, 24).join("")}${chars.length > 24 ? "…" : ""}”`;
    // Above the box, or inside its top edge when the box touches the top of the viewport.
    chip.classList.toggle("inside", at.y < 24);
  };
  const redraw = () => {
    if (!frame) frame = raf(draw);
  };

  const onMove = (e: PointerEvent) => {
    if (!inOverlay(e)) return;
    pendingMove = { x: e.clientX, y: e.clientY };
    redraw();
  };

  const onStopped = (e: Event) => {
    if (!inOverlay(e)) return;
    e.stopImmediatePropagation();
    if (!e.type.startsWith("touch")) e.preventDefault();
    if (e.type === "click") {
      const me = e as MouseEvent;
      const el = targetAt(doc, host, me.clientX, me.clientY);
      if (el) finish({ el, point: { x: me.clientX, y: me.clientY } });
    }
  };

  const onWheel = (e: WheelEvent) => {
    if (!inOverlay(e)) return;
    const under = targetAt(doc, host, e.clientX, e.clientY);
    for (
      let p: Element | null = under;
      p && p !== doc.body && p !== doc.documentElement;
      p = p.parentElement
    ) {
      if (canScroll(win, p, e.deltaX, e.deltaY)) {
        e.preventDefault();
        const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? p.clientHeight : 1;
        p.scrollBy(e.deltaX * unit, e.deltaY * unit);
        break;
      }
    }
  };

  const onScroll = () => {
    // The page moved under a still pointer: the element under it may be another one.
    if (point) pendingMove = point;
    redraw();
  };

  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopImmediatePropagation();
      handlers.onCancel();
      return;
    }
    if (e.key !== "Enter" || e.isComposing) return;
    // Enter on our own controls (the hint bar's buttons) is theirs.
    if (e.composedPath().includes(host)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (outlined?.isConnected) finish({ el: outlined, point: null });
    else handlers.onWholePage();
  };

  const onFocus = (e: FocusEvent) => {
    const t = e.target as Element | null;
    if (!t || t === host || host.contains(t)) return;
    outlined = normalizeTarget(doc, t);
    point = null;
    pendingMove = null;
    redraw();
  };

  const finish = (pick: Pick) => {
    if (stopped) return;
    stop();
    handlers.onPick(pick);
  };

  const capture = { capture: true } as const;
  win.addEventListener("pointermove", onMove, { capture: true, passive: true });
  for (const type of STOPPED) win.addEventListener(type, onStopped, capture);
  win.addEventListener("wheel", onWheel, { capture: true, passive: false });
  win.addEventListener("scroll", onScroll, { capture: true, passive: true });
  win.addEventListener("keydown", onKey, capture);
  doc.addEventListener("focusin", onFocus, capture);
  parts.outline.style.setProperty("visibility", "hidden");

  function stop() {
    if (stopped) return;
    stopped = true;
    win.removeEventListener("pointermove", onMove, capture);
    for (const type of STOPPED) win.removeEventListener(type, onStopped, capture);
    win.removeEventListener("wheel", onWheel, capture);
    win.removeEventListener("scroll", onScroll, capture);
    win.removeEventListener("keydown", onKey, capture);
    doc.removeEventListener("focusin", onFocus, capture);
  }

  return { stop };
}
