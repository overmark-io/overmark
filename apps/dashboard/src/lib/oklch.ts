// OKLCH → sRGB → WCAG 2 relative luminance and contrast (restyle design §3.3), the maths of
// .xano/tmp/shadcn-design/contrast.mjs. Used by theme.test.ts to check the palette.

function toLinearSrgb(l: number, c: number, h: number): [number, number, number] {
  const hr = (h * Math.PI) / 180;
  const a = c * Math.cos(hr);
  const b = c * Math.sin(hr);
  const l_ = l + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = l - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = l - 0.0894841775 * a - 1.291485548 * b;
  const L = l_ ** 3;
  const M = m_ ** 3;
  const S = s_ ** 3;
  return [
    4.0767416621 * L - 3.3077115913 * M + 0.2309699292 * S,
    -1.2684380046 * L + 2.6097574011 * M - 0.3413193965 * S,
    -0.0041960863 * L - 0.7034186147 * M + 1.707614701 * S,
  ];
}

export function parseOklch(value: string): [number, number, number] {
  const m = /^oklch\(\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)\s*(?:\/[^)]*)?\)$/.exec(value.trim());
  if (!m) throw new Error(`not an oklch() colour: ${value}`);
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

/** True when the colour lies inside sRGB (with a small tolerance). */
export function inSrgb(value: string): boolean {
  return toLinearSrgb(...parseOklch(value)).every((x) => x > -0.001 && x < 1.001);
}

export function luminance(value: string): number {
  const [r, g, b] = toLinearSrgb(...parseOklch(value)).map((x) => Math.min(1, Math.max(0, x)));
  return 0.2126 * (r ?? 0) + 0.7152 * (g ?? 0) + 0.0722 * (b ?? 0);
}

export function contrast(a: string, b: string): number {
  const x = luminance(a);
  const y = luminance(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}
