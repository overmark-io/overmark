// The part of the page a person actually sees (widget design §10.3, deviation C3): the visual
// viewport. On a phone, a page wider than the screen grows the layout viewport, so
// `position: fixed; inset: 0` would reach past the screen; pinch-zoom and the on-screen keyboard
// shrink the visual viewport. The widget's root is sized and placed from it and counter-scaled,
// so the widget keeps its size on screen while the page is zoomed and always stays in view. The
// narrow layout is chosen from that width.

/** The visual viewport: `x`, `y` in client px; `w`, `h` in the root's own px; `s` the zoom. */
export interface View {
  x: number;
  y: number;
  w: number;
  h: number;
  s: number;
}

/** Below this width the widget uses the narrow layout (sheets, centred toolbar). */
export const NARROW = 600;

export function viewOf(win: Window): View {
  const vv = win.visualViewport;
  if (!vv) return { x: 0, y: 0, w: win.innerWidth, h: win.innerHeight, s: 1 };
  const s = vv.scale > 0 ? vv.scale : 1;
  return { x: vv.offsetLeft, y: vv.offsetTop, w: vv.width * s, h: vv.height * s, s };
}

/** What is on screen, in client px (where pins are hidden outside it). */
export const onScreen = (v: View) => ({ x: v.x, y: v.y, w: v.w / v.s, h: v.h / v.s });

/** A point in client px, in the root's own px. */
export const toLocal = (v: View, x: number, y: number) => ({
  x: (x - v.x) * v.s,
  y: (y - v.y) * v.s,
});

/**
 * Writes the view onto the root: size, place and zoom; `--om-w` / `--om-h` for sizes;
 * `--om-client`, the transform that lets a layer use client coordinates (pins); and the `narrow`
 * class.
 */
export function placeRoot(el: HTMLElement, v: View): void {
  const set = (k: string, val: string) => el.style.setProperty(k, val);
  set("width", `${v.w}px`);
  set("height", `${v.h}px`);
  set("transform", `translate(${v.x}px,${v.y}px) scale(${1 / v.s})`);
  set("--om-w", `${v.w}px`);
  set("--om-h", `${v.h}px`);
  set("--om-client", `scale(${v.s}) translate(${-v.x}px,${-v.y}px)`);
  el.classList.toggle("narrow", v.w < NARROW);
}
