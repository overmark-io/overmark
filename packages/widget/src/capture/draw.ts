import type { Box } from "./types";
import css from "./viewer.css?inline";

// Drawing a screenshot (screenshots design §7.2): decoded with `createImageBitmap` and drawn on a
// canvas, which no host page's `img-src` governs; the highlight (accent outline, the rest dimmed
// by 15 %) and the pin are drawn over it, never burned into the stored image. Colours are the
// widget's tokens, read from the canvas's computed style.

export interface Marks {
  highlight: Box | null;
  point: { x: number; y: number } | null;
}

let sheet: CSSStyleSheet | undefined;

/** The chunk's own stylesheet, adopted once into the shadow root that holds `el` (CSSOM). */
export function adopt(el: Element): void {
  const root = el.getRootNode() as ShadowRoot;
  if (!sheet) {
    sheet = new CSSStyleSheet();
    sheet.replaceSync(css);
  }
  if (root.adoptedStyleSheets && !root.adoptedStyleSheets.includes(sheet))
    root.adoptedStyleSheets = [...root.adoptedStyleSheets, sheet];
}

export const make = <K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  cls?: string,
  text?: string,
): HTMLElementTagNameMap[K] => {
  const el = doc.createElement(tag);
  if (cls) el.className = cls;
  if (text) el.textContent = text;
  return el;
};

export const button = (doc: Document, cls: string, label: string, text?: string) => {
  const b = make(doc, "button", cls, text);
  b.type = "button";
  if (text !== label) {
    b.setAttribute("aria-label", label);
    b.title = label;
  }
  return b;
};

/**
 * Paints `bmp` into `c` at `w` × `h` CSS px (device-pixel sharp unless `px` gives the canvas's
 * own size), with the marks when `show`.
 */
export function paint(
  c: HTMLCanvasElement,
  bmp: ImageBitmap,
  w: number,
  h: number,
  marks: Marks,
  show: boolean,
  px?: { w: number; h: number },
): void {
  const ratio = c.ownerDocument.defaultView?.devicePixelRatio || 1;
  c.width = px?.w ?? Math.round(w * ratio);
  c.height = px?.h ?? Math.round(h * ratio);
  c.style.setProperty("width", `${w}px`);
  c.style.setProperty("height", `${h}px`);
  const g = c.getContext("2d");
  if (!g) return;
  const W = c.width;
  const H = c.height;
  // One CSS px on this canvas.
  const u = W / w;
  g.drawImage(bmp, 0, 0, W, H);
  if (!show) return;
  const cs = getComputedStyle(c);
  const token = (n: string) => cs.getPropertyValue(`--om-${n}`).trim();
  const hl = marks.highlight;
  if (hl) {
    const x = hl.x * W;
    const y = hl.y * H;
    const bw = hl.w * W;
    const bh = hl.h * H;
    g.save();
    // Light enough that a small highlight (nearly all the picture dimmed) still shows the page
    // as it was (review R17); the outline and the pin carry the "where".
    g.globalAlpha = 0.15;
    g.fillStyle = token("pin-ink");
    g.beginPath();
    g.rect(0, 0, W, H);
    g.rect(x, y, bw, bh);
    g.fill("evenodd");
    g.restore();
    g.lineWidth = 2 * u;
    g.strokeStyle = token("accent");
    g.strokeRect(x - u, y - u, bw + 2 * u, bh + 2 * u);
  }
  const p = marks.point;
  if (p) {
    // The pin of widget design §6.4: its bottom-left corner on the point, 26 px (smaller on a
    // thumbnail), white ring.
    const s = Math.max(12, Math.min(26, w / 12)) * u;
    const x = p.x * W;
    const y = p.y * H;
    g.beginPath();
    g.roundRect(x, y - s, s, s, [s / 2, s / 2, s / 2, s * 0.15]);
    g.fillStyle = token("pin-open");
    g.fill();
    g.lineWidth = 2 * u;
    g.strokeStyle = token("pin-white");
    g.stroke();
  }
}

/** `w` × `h` scaled down (never up) to fit `mw` × `mh`, in whole CSS px. */
export function fit(w: number, h: number, mw: number, mh: number) {
  const s = Math.min(1, mw / w, mh / h);
  return { w: Math.max(1, Math.round(w * s)), h: Math.max(1, Math.round(h * s)) };
}
