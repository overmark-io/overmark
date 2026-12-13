import { describe, expect, it } from "vitest";
import {
  clampView,
  fitScale,
  fitView,
  MAX_SCALE,
  minScale,
  panBy,
  placeBox,
  zoomBy,
  zoomTo,
} from "./zoom";

// The screenshot viewer's pan and zoom (screenshots design §7.3).

const img = { w: 1280, h: 800 };
const box = { w: 640, h: 600 };

describe("zoom", () => {
  it("fit shows the whole image, centred, and never enlarges past 100 %", () => {
    expect(fitScale(img, box)).toBe(0.5);
    expect(fitView(img, box)).toEqual({ scale: 0.5, x: 0, y: 100 });
    expect(fitScale({ w: 100, h: 50 }, box)).toBe(1);
    expect(fitView({ w: 100, h: 50 }, box)).toEqual({ scale: 1, x: 270, y: 275 });
  });

  it("zooms around a point, which stays under the pointer", () => {
    const v = fitView(img, box);
    const at = { x: 320, y: 300 };
    const z = zoomTo(v, 1, at, img, box);
    expect(z.scale).toBe(1);
    // The image point under `at` before and after is the same.
    expect((at.x - v.x) / v.scale).toBeCloseTo((at.x - z.x) / z.scale);
    expect((at.y - v.y) / v.scale).toBeCloseTo((at.y - z.y) / z.scale);
  });

  it("clamps the scale between min(0.25, fit) and 8", () => {
    const v = fitView(img, box);
    expect(zoomBy(v, 1000, img, box).scale).toBe(MAX_SCALE);
    expect(zoomBy(v, 0.0001, img, box).scale).toBe(0.25);
    const huge = { w: 4096, h: 4096 };
    expect(minScale(huge, { w: 400, h: 400 })).toBeCloseTo(400 / 4096);
  });

  it("panning stops at the edges and centres an axis that fits", () => {
    const z = zoomTo(fitView(img, box), 1, { x: 0, y: 0 }, img, box);
    expect(panBy(z, 10_000, 10_000, img, box)).toEqual({ scale: 1, x: 0, y: 0 });
    expect(panBy(z, -10_000, -10_000, img, box)).toEqual({ scale: 1, x: -640, y: -200 });
    // At fit the image is narrower than the stage's height allows: y stays centred.
    expect(clampView({ scale: 0.5, x: 0, y: -50 }, img, box).y).toBe(100);
  });

  it("places a fractional box in stage pixels under the view", () => {
    const v = { scale: 0.5, x: 10, y: 20 };
    expect(placeBox(v, img, { x: 0.25, y: 0.5, w: 0.5, h: 0.25 })).toEqual({
      left: 170,
      top: 220,
      width: 320,
      height: 100,
    });
  });
});
