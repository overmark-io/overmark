// The screenshot viewer's pan and zoom as pure functions (screenshots design §7.3): a view is the
// image's scale and the position of its top-left corner inside the stage, in CSS pixels.

export interface Size {
  w: number;
  h: number;
}

export interface Point {
  x: number;
  y: number;
}

export interface View {
  scale: number;
  x: number;
  y: number;
}

export const MAX_SCALE = 8;
export const ZOOM_STEP = 1.25;
const MIN_SCALE = 0.25;

/** The scale that shows the whole image, never enlarging it past its own pixels. */
export function fitScale(img: Size, box: Size): number {
  if (img.w <= 0 || img.h <= 0 || box.w <= 0 || box.h <= 0) return 1;
  return Math.min(box.w / img.w, box.h / img.h, 1);
}

/** The smallest scale allowed: 0.25, or less when that is what it takes to see it whole. */
export const minScale = (img: Size, box: Size) => Math.min(fitScale(img, box), MIN_SCALE);

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/**
 * Keeps the image where it can be seen: centred on an axis where it is smaller than the stage,
 * else with no gap between its edge and the stage's edge.
 */
export function clampView(v: View, img: Size, box: Size): View {
  const w = img.w * v.scale;
  const h = img.h * v.scale;
  return {
    scale: v.scale,
    x: w <= box.w ? (box.w - w) / 2 : clamp(v.x, box.w - w, 0),
    y: h <= box.h ? (box.h - h) / 2 : clamp(v.y, box.h - h, 0),
  };
}

/** The whole image, centred. */
export function fitView(img: Size, box: Size): View {
  return clampView({ scale: fitScale(img, box), x: 0, y: 0 }, img, box);
}

/** Zooms to `scale` keeping the image point under `at` (stage coordinates) where it is. */
export function zoomTo(v: View, scale: number, at: Point, img: Size, box: Size): View {
  const next = clamp(scale, minScale(img, box), MAX_SCALE);
  const k = next / v.scale;
  return clampView(
    { scale: next, x: at.x - (at.x - v.x) * k, y: at.y - (at.y - v.y) * k },
    img,
    box,
  );
}

/** Zooms by a factor around `at` (the stage's centre when omitted). */
export function zoomBy(v: View, factor: number, img: Size, box: Size, at?: Point): View {
  return zoomTo(v, v.scale * factor, at ?? { x: box.w / 2, y: box.h / 2 }, img, box);
}

export function panBy(v: View, dx: number, dy: number, img: Size, box: Size): View {
  return clampView({ scale: v.scale, x: v.x + dx, y: v.y + dy }, img, box);
}

/** A box given in fractions of the image, in stage pixels under the view. */
export function placeBox(
  v: View,
  img: Size,
  r: { x: number; y: number; w: number; h: number },
): { left: number; top: number; width: number; height: number } {
  return {
    left: v.x + r.x * img.w * v.scale,
    top: v.y + r.y * img.h * v.scale,
    width: r.w * img.w * v.scale,
    height: r.h * img.h * v.scale,
  };
}
