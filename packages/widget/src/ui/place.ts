// Where a popover goes beside a point (widget design §10.3): right of the pin, flipped left when
// it does not fit, kept 12 px inside the viewport. Pure, so it can be tested without layout.

export const EDGE = 12;
const PIN = 26;
const GAP = 8;
/** The toolbar's band (16 + 44 + 8) along its side: a popover stays out of it. */
export const DOCK = 68;

export function placeBeside(
  point: { x: number; y: number },
  size: { w: number; h: number },
  viewport: { w: number; h: number },
  /** The pin's width to clear on the right (0 for a bare point). */
  pin = PIN,
  /** The side the toolbar docks on (§14): its band is kept clear. */
  dock = "bottom",
): { x: number; y: number; side: "right" | "left" } {
  const [t = 0, r = 0, b = 0, l = 0] = ["top", "right", "bottom", "left"].map((s) =>
    s === dock ? DOCK : EDGE,
  );
  let side: "right" | "left" = "right";
  let x = point.x + pin + GAP;
  if (x + size.w > viewport.w - r) {
    const left = point.x - GAP - size.w;
    if (left >= l) {
      x = left;
      side = "left";
    } else x = Math.max(l, viewport.w - r - size.w);
  }
  // Top aligned with the pin's top; kept inside the viewport.
  const top = point.y - (pin ? PIN : 0);
  const y = Math.min(Math.max(t, top), Math.max(t, viewport.h - b - size.h));
  return { x: Math.round(Math.max(l, x)), y: Math.round(y), side };
}
