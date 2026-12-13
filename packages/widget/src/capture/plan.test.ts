// @vitest-environment jsdom
import { SCREENSHOT_LIMITS } from "@overmark/shared/limits";
import { describe, expect, it } from "vitest";
import { highlightOf, pageBackground, pointOf, scaleFor } from "./plan";

// Screenshots design §4.3 and §10.1: scale within every limit, highlight and point fractions,
// the page background.

const fitsLimits = (w: number, h: number, s: number) => {
  const W = Math.floor(w * s);
  const H = Math.floor(h * s);
  return (
    W <= SCREENSHOT_LIMITS.maxSide &&
    H <= SCREENSHOT_LIMITS.maxSide &&
    W * H <= SCREENSHOT_LIMITS.maxPixels &&
    W >= SCREENSHOT_LIMITS.minSide &&
    H >= SCREENSHOT_LIMITS.minSide
  );
};

describe("scale", () => {
  it("is min(dpr, 2) on ordinary viewports", () => {
    expect(scaleFor(1280, 800, 1)).toBe(1);
    expect(scaleFor(1280, 800, 2)).toBe(2);
    expect(scaleFor(390, 844, 3)).toBe(2);
    expect(scaleFor(1280, 800, 1.25)).toBe(1.25);
    expect(scaleFor(1280, 800, 0)).toBe(1);
  });

  it("fits 4096 px a side and 8 388 608 px in total, at DPR 1, 2 and 3", () => {
    for (const [w, h] of [
      [1280, 800],
      [1440, 900],
      [2560, 1440],
      [3840, 2160],
      [5120, 1440],
      [390, 844],
      [8000, 600],
    ] as const) {
      for (const dpr of [1, 2, 3]) {
        const s = scaleFor(w, h, dpr);
        expect([w, h, dpr, fitsLimits(w, h, s)]).toEqual([w, h, dpr, true]);
      }
    }
    expect(scaleFor(2560, 1440, 2)).toBeLessThan(2);
    expect(scaleFor(5000, 600, 1)).toBeCloseTo(0.81, 2);
  });

  it("never draws a side under 16 px", () => {
    expect(Math.floor(10 * scaleFor(10, 400, 1))).toBeGreaterThanOrEqual(16);
  });
});

describe("highlight and point", () => {
  it("fractions of the viewport, 4 decimals", () => {
    expect(highlightOf({ x: 128, y: 80, w: 256, h: 160 }, 1280, 800)).toEqual({
      x: 0.1,
      y: 0.1,
      w: 0.2,
      h: 0.2,
    });
    expect(pointOf({ x: 640, y: 200 }, 1280, 800)).toEqual({ x: 0.5, y: 0.25 });
    expect(highlightOf({ x: 1, y: 1, w: 1, h: 1 }, 3, 3)).toEqual({
      x: 0.3333,
      y: 0.3333,
      w: 0.3334,
      h: 0.3334,
    });
  });

  it("clipped to the viewport; null when off-screen or absent", () => {
    expect(highlightOf({ x: -100, y: 700, w: 300, h: 300 }, 1000, 800)).toEqual({
      x: 0,
      y: 0.875,
      w: 0.2,
      h: 0.125,
    });
    expect(highlightOf({ x: 0, y: 900, w: 100, h: 100 }, 1000, 800)).toBeNull();
    expect(highlightOf({ x: 10, y: 10, w: 0, h: 10 }, 1000, 800)).toBeNull();
    expect(highlightOf(null, 1000, 800)).toBeNull();
    expect(pointOf(null, 1000, 800)).toBeNull();
    expect(pointOf({ x: -5, y: 2000 }, 1000, 800)).toEqual({ x: 0, y: 1 });
  });

  it("stays inside the image (x + w ≤ 1, as the server checks)", () => {
    for (let x = 0; x < 1000; x += 37) {
      const r = highlightOf({ x, y: x / 2, w: 333.3, h: 211.7 }, 1000, 800);
      if (r) {
        expect(r.x + r.w).toBeLessThanOrEqual(1.0001);
        expect(r.y + r.h).toBeLessThanOrEqual(1.0001);
      }
    }
  });
});

describe("page background", () => {
  it("<html>'s, then <body>'s, then white", () => {
    document.documentElement.style.backgroundColor = "";
    document.body.style.backgroundColor = "";
    expect(pageBackground(document, window)).toBe("#ffffff");
    document.body.style.backgroundColor = "rgb(1, 2, 3)";
    expect(pageBackground(document, window)).toBe("rgb(1, 2, 3)");
    document.documentElement.style.backgroundColor = "rgba(0, 0, 0, 0)";
    expect(pageBackground(document, window)).toBe("rgb(1, 2, 3)");
    document.documentElement.style.backgroundColor = "rgb(9, 9, 9)";
    expect(pageBackground(document, window)).toBe("rgb(9, 9, 9)");
  });
});
