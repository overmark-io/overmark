import { SCREENSHOT_LIMITS } from "@overmark/shared/limits";
import type { Box } from "./types";

// Pure arithmetic of a capture (screenshots design §4.3): the scale that fits the server's
// limits, the highlight and point as fractions of the image, and the page's background.

const { maxSide, maxPixels, minSide } = SCREENSHOT_LIMITS;

/** `min(dpr, 2)` within 4096 px a side and 8 388 608 px in total; floored to 2 decimals. */
export function scaleFor(w: number, h: number, dpr: number): number {
  const s = Math.min(
    dpr > 0 ? dpr : 1,
    2,
    maxSide / Math.max(w, h),
    Math.sqrt(maxPixels / (w * h)),
  );
  return Math.max(Math.floor(s * 100) / 100, minSide / Math.min(w, h));
}

const unit = (v: number) => Math.min(1, Math.max(0, v));
const r4 = (v: number) => Math.round(unit(v) * 10_000) / 10_000;

/** The element's box as fractions of a `w` × `h` viewport, clipped to it; null when off-screen. */
export function highlightOf(r: Box | null, w: number, h: number): Box | null {
  if (!r) return null;
  const x = r4(r.x / w);
  const y = r4(r.y / h);
  const bw = r4((r.x + r.w) / w) - x;
  const bh = r4((r.y + r.h) / h) - y;
  if (bw <= 0 || bh <= 0) return null;
  return { x, y, w: r4(bw), h: r4(bh) };
}

export function pointOf(
  p: { x: number; y: number } | null,
  w: number,
  h: number,
): { x: number; y: number } | null {
  return p ? { x: r4(p.x / w), y: r4(p.y / h) } : null;
}

const CLEAR = /^transparent$|rgba\([^)]*,\s*0\)$|\/\s*0\)$/;

/** The first non-transparent background of `<html>`, then `<body>`; white otherwise. */
export function pageBackground(doc: Document, win: Window): string {
  for (const el of [doc.documentElement, doc.body]) {
    if (!el) continue;
    const c = win.getComputedStyle(el).backgroundColor;
    if (c && !CLEAR.test(c)) return c;
  }
  return "#ffffff";
}
