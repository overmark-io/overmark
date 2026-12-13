import { describe, expect, it } from "vitest";
import {
  ALL,
  effective,
  nearest,
  type Pos,
  parsePos,
  placement,
  posLabel,
  posName,
  step,
} from "./position";

// Widget design §14: the toolbar's 12 positions, the site default, the narrow rule, the drop and
// the arrow keys.

const p = (name: string) => parsePos(name) as Pos;

describe("position names", () => {
  it("has 12 distinct positions with their data-position names and accessible names", () => {
    expect(ALL.map(posName)).toEqual([
      "top-left",
      "top-center",
      "top-right",
      "right-top",
      "right-center",
      "right-bottom",
      "bottom-left",
      "bottom-center",
      "bottom-right",
      "left-top",
      "left-center",
      "left-bottom",
    ]);
    expect(ALL.map(posLabel)).toContain("Bottom, right");
    expect(posLabel(p("left-center"))).toBe("Left, middle");
    expect(posLabel(p("top-center"))).toBe("Top, centre");
    expect(new Set(ALL.map(posLabel)).size).toBe(12);
  });

  it("parses every name back; anything else is null (the caller falls back)", () => {
    for (const q of ALL) expect(parsePos(posName(q))).toEqual(q);
    for (const bad of ["", "bottom", "right", "middle-left", "Bottom-Right", "left-right", null])
      expect(parsePos(bad)).toBeNull();
    expect(parsePos(undefined)).toBeNull();
  });
});

describe("effective", () => {
  it("defaults to bottom right (bottom left on RTL), bottom centre on narrow screens", () => {
    expect(effective(null, false, false)).toEqual(p("bottom-right"));
    expect(effective(null, false, true)).toEqual(p("bottom-left"));
    expect(effective(null, true, false)).toEqual(p("bottom-center"));
    // The launcher keeps its corner on a phone.
    expect(effective(null, true, false, true)).toEqual(p("bottom-right"));
  });

  it("keeps a chosen position on wide screens and top/bottom on narrow ones", () => {
    for (const q of ALL) expect(effective(q, false, false)).toEqual(q);
    expect(effective(p("top-left"), true, false)).toEqual(p("top-left"));
    expect(effective(p("bottom-center"), true, true)).toEqual(p("bottom-center"));
  });

  it("maps left and right to the bottom on narrow screens", () => {
    for (const at of ["top", "center", "bottom"]) {
      expect(effective(p(`left-${at}`), true, false)).toEqual(p("bottom-left"));
      expect(effective(p(`right-${at}`), true, false)).toEqual(p("bottom-right"));
    }
  });
});

describe("nearest", () => {
  const W = 1440;
  const H = 900;
  it("snaps to the closest side and the third along it", () => {
    expect(nearest(1400, 880, W, H)).toEqual(p("bottom-right"));
    expect(nearest(720, 880, W, H)).toEqual(p("bottom-center"));
    expect(nearest(100, 860, W, H)).toEqual(p("bottom-left"));
    expect(nearest(720, 20, W, H)).toEqual(p("top-center"));
    expect(nearest(20, 450, W, H)).toEqual(p("left-center"));
    expect(nearest(1420, 100, W, H)).toEqual(p("right-top"));
    expect(nearest(1420, 850, W, H)).toEqual(p("right-bottom"));
    expect(nearest(30, 60, W, H)).toEqual(p("left-top"));
    expect(nearest(60, 30, W, H)).toEqual(p("top-left"));
  });

  it("only offers top and bottom on narrow screens", () => {
    expect(nearest(10, 500, 390, 844, true)).toEqual(p("bottom-left"));
    expect(nearest(380, 300, 390, 844, true)).toEqual(p("top-right"));
    expect(nearest(195, 820, 390, 844, true)).toEqual(p("bottom-center"));
  });
});

describe("step (arrow keys)", () => {
  const go = (from: string, key: string, narrow = false) => {
    const to = step(p(from), key, narrow);
    return to && posName(to);
  };

  it("moves along a side, turns at the corners, and crosses to the other side", () => {
    expect(go("bottom-right", "ArrowLeft")).toBe("bottom-center");
    expect(go("bottom-center", "ArrowLeft")).toBe("bottom-left");
    expect(go("bottom-left", "ArrowLeft")).toBe("left-bottom");
    expect(go("bottom-right", "ArrowRight")).toBe("right-bottom");
    expect(go("right-bottom", "ArrowUp")).toBe("right-center");
    expect(go("right-top", "ArrowUp")).toBe("top-right");
    expect(go("left-top", "ArrowUp")).toBe("top-left");
    expect(go("top-left", "ArrowLeft")).toBe("left-top");
    expect(go("bottom-right", "ArrowUp")).toBe("top-right");
    expect(go("top-center", "ArrowDown")).toBe("bottom-center");
    expect(go("left-center", "ArrowRight")).toBe("right-center");
  });

  it("does nothing towards the edge it is on, or for other keys", () => {
    expect(go("bottom-right", "ArrowDown")).toBeNull();
    expect(go("left-center", "ArrowLeft")).toBeNull();
    expect(go("top-center", "ArrowUp")).toBeNull();
    expect(go("bottom-right", "Enter")).toBeNull();
    expect(go("bottom-right", "Home")).toBeNull();
  });

  it("reaches all 12 positions from the default", () => {
    const seen = new Set<string>(["bottom-right"]);
    const queue = ["bottom-right"];
    while (queue.length) {
      const from = queue.shift() as string;
      for (const k of ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"]) {
        const to = go(from, k);
        if (to && !seen.has(to)) {
          seen.add(to);
          queue.push(to);
        }
      }
    }
    expect(seen.size).toBe(12);
  });

  it("stays on the top and bottom on narrow screens", () => {
    expect(go("bottom-left", "ArrowLeft", true)).toBeNull();
    expect(go("bottom-right", "ArrowRight", true)).toBeNull();
    expect(go("bottom-center", "ArrowUp", true)).toBe("top-center");
    expect(go("top-left", "ArrowDown", true)).toBe("bottom-left");
    expect(go("top-left", "ArrowRight", true)).toBe("top-center");
  });
});

describe("placement", () => {
  it("bottom right is the old corner: column dock, aligned right, menu above its button", () => {
    const s = placement(p("bottom-right"), false);
    expect(s["--om-dd"]).toBe("column");
    expect(s["--om-da"]).toBe("flex-end");
    expect(s["--om-pm"]).toBe("auto 0 calc(var(--om-bar) + 8px) auto");
    expect(s["--om-mn"]).toBe("auto 0 calc(100% + 8px) auto");
    expect(s["--om-o"]).toBe("bottom right");
    expect(s["--om-in"]).toBe("0 4px");
  });

  it("opens away from the docked edge on every side", () => {
    expect(placement(p("top-left"), false)["--om-mn"]).toBe("calc(100% + 8px) auto auto 0");
    expect(placement(p("left-top"), false)["--om-mn"]).toBe("0 auto auto calc(100% + 8px)");
    expect(placement(p("right-bottom"), false)["--om-mn"]).toBe("auto calc(100% + 8px) 0 auto");
    expect(placement(p("left-center"), false)["--om-pm"]).toBe(
      "auto auto auto calc(var(--om-bar) + 8px)",
    );
  });

  it("puts the toast across from the toolbar while something is open: far edge, far end", () => {
    const tt = (n: string) => placement(p(n), false)["--om-tt"];
    expect(tt("bottom-right")).toBe("0 auto auto 0");
    expect(tt("bottom-left")).toBe("0 0 auto auto");
    expect(tt("bottom-center")).toBe("0 0 auto auto");
    expect(tt("top-right")).toBe("auto auto 0 0");
    expect(tt("left-center")).toBe("auto 0 0 auto");
    expect(tt("left-bottom")).toBe("0 0 auto auto");
    expect(tt("right-top")).toBe("auto auto 0 0");
  });

  it("opens the menu from the right end of a narrow toolbar", () => {
    expect(placement(p("top-left"), true)["--om-mn"]).toBe("calc(100% + 8px) 0 auto auto");
  });
});
