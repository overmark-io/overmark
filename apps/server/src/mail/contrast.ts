// WCAG 2.x contrast, used to pick readable text on a brand color the customer chose.

const LIGHT_TEXT = "#ffffff";
const DARK_TEXT = "#111827";

function channel(value: number): number {
  const c = value / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

/** Relative luminance of a `#rrggbb` color, 0 (black) to 1 (white). */
export function luminance(hex: string): number {
  const match = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  if (!match) throw new Error(`not a #rrggbb color: ${hex}`);
  const [r, g, b] = match.slice(1).map((part) => channel(Number.parseInt(part, 16))) as [
    number,
    number,
    number,
  ];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrastRatio(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

/** White or near-black, whichever reads better on `hex` (button labels). */
export function buttonTextColor(hex: string): typeof LIGHT_TEXT | typeof DARK_TEXT {
  return contrastRatio(hex, LIGHT_TEXT) >= contrastRatio(hex, DARK_TEXT) ? LIGHT_TEXT : DARK_TEXT;
}

/**
 * The brand color for link text on a white card when it is readable there (WCAG AA, 4.5:1),
 * else near-black: a pale yellow brand would make links invisible.
 */
export function linkColor(hex: string): string {
  return contrastRatio(hex, LIGHT_TEXT) >= 4.5 ? hex : DARK_TEXT;
}

/** True when `hex` is too close to white to stand out on a white card (it needs an outline). */
export function needsOutline(hex: string): boolean {
  return contrastRatio(hex, LIGHT_TEXT) < 1.5;
}
