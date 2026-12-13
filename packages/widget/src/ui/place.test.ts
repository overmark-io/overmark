import { describe, expect, it } from "vitest";
import { DOCK, EDGE, placeBeside } from "./place";

// Widget design §10.3: a popover goes right of its pin, flips left when it does not fit, and
// stays 12 px inside the viewport and above the toolbar.

const vp = { w: 1000, h: 800 };
const size = { w: 340, h: 300 };

describe("placeBeside", () => {
  it("right of the pin, top aligned with it", () => {
    expect(placeBeside({ x: 100, y: 200 }, size, vp)).toEqual({ x: 134, y: 174, side: "right" });
  });

  it("flips left when the right side does not fit", () => {
    const at = placeBeside({ x: 900, y: 200 }, size, vp);
    expect(at.side).toBe("left");
    expect(at.x).toBe(900 - 8 - 340);
  });

  it("stays inside the viewport and above the toolbar", () => {
    expect(placeBeside({ x: 100, y: 5 }, size, vp).y).toBe(EDGE);
    expect(placeBeside({ x: 100, y: 790 }, size, vp).y).toBe(800 - DOCK - 300);
    const narrow = placeBeside({ x: 150, y: 200 }, size, { w: 400, h: 800 });
    expect(narrow.x).toBeGreaterThanOrEqual(EDGE);
    expect(narrow.x + size.w).toBeLessThanOrEqual(400 - EDGE);
  });
});

describe("placeBeside with the toolbar elsewhere (§14)", () => {
  it("keeps the toolbar's band clear on the side it docks on", () => {
    expect(placeBeside({ x: 100, y: 10 }, size, vp, undefined, "top").y).toBe(DOCK);
    expect(placeBeside({ x: 100, y: 790 }, size, vp, undefined, "top").y).toBe(800 - EDGE - 300);
    expect(placeBeside({ x: 5, y: 200 }, size, vp, 0, "left").x).toBeGreaterThanOrEqual(DOCK);
    const right = placeBeside({ x: 900, y: 200 }, size, vp, undefined, "right");
    expect(right.x + size.w).toBeLessThanOrEqual(1000 - DOCK);
  });
});
