// The pin tracker (widget design §6.3): one owner of every pin's position. Batched rect reads in
// requestAnimationFrame, only when something may have moved; all reads before all writes; only
// `transform` and `visibility` are written, and only when they changed.

import { onScreen, viewOf } from "../ui/frame";

export interface Rect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface Point {
  x: number;
  y: number;
  visible: boolean;
}

/** The anchor point inside an element's box. */
export function pointIn(rect: Rect, offsetX: number, offsetY: number): { x: number; y: number } {
  return { x: rect.left + offsetX * rect.width, y: rect.top + offsetY * rect.height };
}

/**
 * Hidden when the box has no area, or the point is outside its clipper or what is on screen (the
 * visual viewport, in client coordinates; `x`, `y` are its offset, 0 unless zoomed).
 */
export function isHidden(
  rect: Rect,
  point: { x: number; y: number },
  clip: Rect | null,
  viewport: { x?: number; y?: number; w: number; h: number },
): boolean {
  if (rect.width <= 0 || rect.height <= 0) return true;
  const outside = (r: Rect) =>
    point.x < r.left - 0.5 ||
    point.y < r.top - 0.5 ||
    point.x > r.left + r.width + 0.5 ||
    point.y > r.top + r.height + 0.5;
  if (clip && outside(clip)) return true;
  return outside({
    left: viewport.x ?? 0,
    top: viewport.y ?? 0,
    width: viewport.w,
    height: viewport.h,
  });
}

interface Tracked {
  el: Element;
  boxed: boolean | null;
  offsetX: number;
  offsetY: number;
  clipper: Element | null;
  near: boolean;
  point: Point;
}

interface Placed {
  node: HTMLElement;
  /** The pin whose point it sits on. */
  source: string;
  kind: "pin" | "cluster";
  written: { t: string; v: string } | null;
}

export interface TrackerDeps {
  win: Window & typeof globalThis;
  /** Our own host: never counted as an occluder. */
  host: Element;
  measure?: (el: Element) => Rect;
  viewport?: () => { x?: number; y?: number; w: number; h: number };
  clipperOf?: (el: Element) => Element | null;
  hitTest?: (x: number, y: number) => Element | null;
  /** Height of a pin: its point is the bottom-left corner. */
  pinHeight?: number;
  /** Called after each pass's writes, for popovers that follow a pin. */
  onPass?: () => void;
  /** Visible points at settle (in attach order), for clustering. */
  onSettle?: (points: { id: string; x: number; y: number }[]) => void;
  /** Called when an element gets or loses a box (`display: none`, zero size; §6.1 groups). */
  onBox?: (id: string, boxed: boolean) => void;
}

export interface Tracker {
  attach(id: string, el: Element, offsetX: number, offsetY: number): void;
  detach(id: string): void;
  has(id: string): boolean;
  element(id: string): Element | null;
  /** A pin button (or cluster badge) to position; null removes it. */
  place(key: string, node: HTMLElement | null, source?: string, kind?: Placed["kind"]): void;
  setClustered(ids: Set<string>): void;
  point(id: string): Point | null;
  /** Run a pass now (reads, then writes). */
  pass(): void;
  /** Schedule a pass in the next frame. */
  schedule(): void;
  /** Occlusion and clustering now. */
  settle(): void;
  start(): void;
  stop(): void;
}

export function createTracker(deps: TrackerDeps): Tracker {
  const { win } = deps;
  const doc = win.document;
  const raf = win.requestAnimationFrame.bind(win);
  const setT = win.setTimeout.bind(win);
  const clearT = win.clearTimeout.bind(win);
  const pinHeight = deps.pinHeight ?? 26;
  const measure = deps.measure ?? ((el: Element) => el.getBoundingClientRect());
  const viewport = deps.viewport ?? (() => onScreen(viewOf(win)));
  const clipperOf =
    deps.clipperOf ??
    ((el: Element) => {
      for (
        let p = el.parentElement;
        p && p !== doc.body && p !== doc.documentElement;
        p = p.parentElement
      ) {
        const cs = win.getComputedStyle(p);
        if (cs.overflowX !== "visible" || cs.overflowY !== "visible") return p;
      }
      return null;
    });
  const hitTest =
    deps.hitTest ??
    ((x: number, y: number) => {
      // WebKit may list nodes inside our shadow root, not retargeted to the host: skip them.
      for (const e of doc.elementsFromPoint(x, y))
        if (e !== deps.host && e.getRootNode() === doc) return e;
      return null;
    });

  const tracked = new Map<string, Tracked>();
  const placed = new Map<string, Placed>();
  let clustered = new Set<string>();
  const occluded = new Set<string>();
  let frame = 0;
  let scrollingUntil = 0;
  /** Where the last settle stopped checking occlusion: the next one goes on from there. */
  let cursor = 0;
  /** Pins still to check since the last pass; -1 right after a pass. */
  let sweep = -1;
  let settleTimer: number | undefined;
  let tick: number | undefined;
  let running = false;
  const cleanups: (() => void)[] = [];

  const box = (id: string, t: Tracked, r: Rect) => {
    const boxed = r.width > 0 && r.height > 0;
    if (boxed !== t.boxed) {
      t.boxed = boxed;
      deps.onBox?.(id, boxed);
    }
  };

  const io =
    typeof win.IntersectionObserver === "function"
      ? new win.IntersectionObserver(
          (entries) => {
            for (const e of entries) {
              for (const [id, t] of tracked) {
                if (t.el !== e.target) continue;
                t.near = e.isIntersecting;
                box(id, t, e.boundingClientRect);
              }
            }
            schedule();
          },
          { rootMargin: "200px" },
        )
      : null;

  function pass() {
    frame = 0;
    // Reads.
    const vp = viewport();
    const clipRects = new Map<Element, Rect>();
    for (const [id, t] of tracked) {
      if (!t.near || !t.el.isConnected) {
        t.point = { ...t.point, visible: false };
        continue;
      }
      const rect = measure(t.el);
      let clip: Rect | null = null;
      if (t.clipper) {
        clip = clipRects.get(t.clipper) ?? measure(t.clipper);
        clipRects.set(t.clipper, clip);
      }
      const p = pointIn(rect, t.offsetX, t.offsetY);
      box(id, t, rect);
      t.point = { x: p.x, y: p.y, visible: !isHidden(rect, p, clip, vp) };
    }
    // Writes.
    for (const pl of placed.values()) {
      const t = tracked.get(pl.source);
      const shown =
        !!t &&
        t.point.visible &&
        !occluded.has(pl.source) &&
        (pl.kind === "cluster" || !clustered.has(pl.source));
      // A pin's sharp bottom-left corner sits on the point; a cluster badge is centred on it.
      const dx = pl.kind === "cluster" ? -14 : 0;
      const dy = pl.kind === "cluster" ? -14 : -pinHeight;
      const tf = t
        ? `translate3d(${Math.round(t.point.x + dx)}px, ${Math.round(t.point.y + dy)}px, 0)`
        : "";
      const v = shown ? "visible" : "hidden";
      if (pl.written?.t !== tf) pl.node.style.setProperty("transform", tf);
      if (pl.written?.v !== v) pl.node.style.setProperty("visibility", v);
      pl.written = { t: tf, v };
    }
    deps.onPass?.();
    sweep = -1;
    if (running && Date.now() < scrollingUntil) schedule();
    clearT(settleTimer);
    settleTimer = setT(settle, 120);
  }

  function settle() {
    if (!running && placed.size === 0) return;
    const visible: { id: string; x: number; y: number }[] = [];
    const shown: [string, Tracked][] = [];
    let changed = false;
    for (const [id, t] of tracked) {
      if (t.point.visible) shown.push([id, t]);
      else if (occluded.delete(id)) changed = true;
    }
    // Occlusion for at most 60 pins per settle, continuing where the last one stopped, so every
    // visible pin is checked within a few settles (deviation C7). Another settle follows until
    // each pin visible since the last pass has been checked once.
    const n = Math.min(60, shown.length);
    if (cursor >= shown.length) cursor = 0;
    for (let k = 0; k < n; k++) {
      const [id, t] = shown[(cursor + k) % shown.length] as [string, Tracked];
      const top = hitTest(t.point.x, t.point.y);
      const ok = !top || top === t.el || t.el.contains(top) || top.contains(t.el);
      if (ok === occluded.has(id)) {
        changed = true;
        if (ok) occluded.delete(id);
        else occluded.add(id);
      }
    }
    cursor = shown.length > n ? (cursor + n) % shown.length : 0;
    sweep = (sweep < 0 ? shown.length : sweep) - n;
    for (const [id, t] of shown) {
      if (!occluded.has(id)) visible.push({ id, x: t.point.x, y: t.point.y });
    }
    deps.onSettle?.(visible);
    if (changed) schedule();
    else if (sweep > 0) {
      clearT(settleTimer);
      settleTimer = setT(settle, 120);
    }
  }

  function schedule() {
    if (!frame) frame = raf(pass);
  }

  const onScroll = () => {
    scrollingUntil = Date.now() + 150;
    schedule();
  };

  return {
    attach(id, el, offsetX, offsetY) {
      const prev = tracked.get(id);
      if (prev && prev.el === el) return;
      if (prev) io?.unobserve(prev.el);
      tracked.set(id, {
        el,
        boxed: null,
        offsetX,
        offsetY,
        clipper: clipperOf(el),
        // Measured in the next pass; the IntersectionObserver then keeps it up to date.
        near: true,
        point: { x: 0, y: 0, visible: false },
      });
      io?.observe(el);
      schedule();
    },
    detach(id) {
      const t = tracked.get(id);
      if (!t) return;
      tracked.delete(id);
      occluded.delete(id);
      if (![...tracked.values()].some((o) => o.el === t.el)) io?.unobserve(t.el);
      schedule();
    },
    has: (id) => tracked.has(id),
    element: (id) => tracked.get(id)?.el ?? null,
    place(key, node, source = key, kind = "pin") {
      if (!node) placed.delete(key);
      else {
        const prev = placed.get(key);
        placed.set(key, { node, source, kind, written: prev?.node === node ? prev.written : null });
      }
      schedule();
    },
    setClustered(ids) {
      clustered = ids;
      schedule();
    },
    point: (id) => tracked.get(id)?.point ?? null,
    pass,
    schedule,
    settle,
    start() {
      if (running) return;
      running = true;
      const opts = { capture: true, passive: true } as const;
      win.addEventListener("scroll", onScroll, opts);
      win.addEventListener("resize", schedule, opts);
      for (const type of ["transitionend", "animationend", "load"]) {
        doc.addEventListener(type, schedule, opts);
      }
      // Pinch-zoom pans and the keyboard move what is on screen without a page scroll.
      win.visualViewport?.addEventListener("resize", schedule);
      win.visualViewport?.addEventListener("scroll", schedule);
      let ro: ResizeObserver | null = null;
      if (typeof win.ResizeObserver === "function") {
        const r = new win.ResizeObserver(() => schedule());
        r.observe(doc.documentElement);
        if (doc.body) r.observe(doc.body);
        ro = r;
      }
      const onVisibility = () => {
        win.clearInterval(tick);
        if (!doc.hidden) tick = win.setInterval(schedule, 1000);
      };
      doc.addEventListener("visibilitychange", onVisibility);
      onVisibility();
      cleanups.push(() => {
        win.removeEventListener("scroll", onScroll, opts);
        win.removeEventListener("resize", schedule, opts);
        for (const type of ["transitionend", "animationend", "load"]) {
          doc.removeEventListener(type, schedule, opts);
        }
        win.visualViewport?.removeEventListener("resize", schedule);
        win.visualViewport?.removeEventListener("scroll", schedule);
        ro?.disconnect();
        doc.removeEventListener("visibilitychange", onVisibility);
        win.clearInterval(tick);
      });
      schedule();
    },
    stop() {
      running = false;
      for (const fn of cleanups.splice(0)) fn();
      clearT(settleTimer);
    },
  };
}
