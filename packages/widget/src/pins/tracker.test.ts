// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { clusterPoints } from "./cluster";
import { createTracker, isHidden, pointIn, type Rect } from "./tracker";

// Widget design §11.2: tracker point maths, clipper and viewport hiding, write-only-on-change,
// cluster membership. Layout comes from an injected `measure`, never from jsdom.

describe("point maths", () => {
  it("offsets are fractions of the box", () => {
    expect(pointIn({ left: 100, top: 50, width: 200, height: 40 }, 0.25, 0.5)).toEqual({
      x: 150,
      y: 70,
    });
  });

  it("hidden without area, outside the clipper, or outside the viewport", () => {
    const vp = { w: 1000, h: 800 };
    const r: Rect = { left: 10, top: 10, width: 100, height: 20 };
    expect(isHidden(r, { x: 50, y: 20 }, null, vp)).toBe(false);
    expect(isHidden({ ...r, width: 0 }, { x: 10, y: 20 }, null, vp)).toBe(true);
    expect(isHidden(r, { x: 50, y: 20 }, { left: 0, top: 30, width: 500, height: 100 }, vp)).toBe(
      true,
    );
    expect(isHidden(r, { x: 50, y: 900 }, null, vp)).toBe(true);
    expect(isHidden(r, { x: -1, y: 20 }, null, vp)).toBe(true);
  });
});

function setup(
  rects: Map<Element, Rect>,
  clip: Map<Element, Element> = new Map(),
  hitTest: (x: number, y: number) => Element | null = () => null,
) {
  const host = document.createElement("div");
  let frame: FrameRequestCallback | null = null;
  const win = {
    document,
    requestAnimationFrame: (cb: FrameRequestCallback) => {
      frame = cb;
      return 1;
    },
    setTimeout: (fn: () => void) => setTimeout(fn, 0),
    clearTimeout: (t: number) => clearTimeout(t),
    IntersectionObserver: undefined,
  } as unknown as Window & typeof globalThis;
  const measure = vi.fn((el: Element) => rects.get(el) ?? { left: 0, top: 0, width: 0, height: 0 });
  const onSettle = vi.fn();
  const tracker = createTracker({
    win,
    host,
    measure,
    viewport: () => ({ w: 1000, h: 800 }),
    clipperOf: (el) => clip.get(el) ?? null,
    hitTest,
    onSettle,
  });
  const flush = () => {
    const f = frame;
    frame = null;
    f?.(0);
  };
  return { tracker, measure, flush, onSettle };
}

describe("tracker", () => {
  it("writes transform and visibility once, and again only when they change", () => {
    const el = document.createElement("p");
    document.body.append(el);
    const rects = new Map<Element, Rect>([[el, { left: 100, top: 100, width: 100, height: 50 }]]);
    const { tracker, flush } = setup(rects);
    tracker.attach("a", el, 0.5, 0.5);
    const pin = document.createElement("button");
    const set = vi.spyOn(pin.style, "setProperty");
    tracker.place("a", pin);
    flush();
    expect(pin.style.getPropertyValue("transform")).toBe("translate3d(150px, 99px, 0px)");
    expect(pin.style.getPropertyValue("visibility")).toBe("visible");
    expect(set).toHaveBeenCalledTimes(2);
    tracker.pass();
    expect(set).toHaveBeenCalledTimes(2);
    rects.set(el, { left: 100, top: 1000, width: 100, height: 50 });
    tracker.pass();
    expect(pin.style.getPropertyValue("visibility")).toBe("hidden");
    expect(set).toHaveBeenCalledTimes(4);
  });

  it("hides a point clipped by its scroller and measures each clipper once per pass", () => {
    const a = document.createElement("li");
    const b = document.createElement("li");
    const scroller = document.createElement("ul");
    scroller.append(a, b);
    document.body.append(scroller);
    const rects = new Map<Element, Rect>([
      [a, { left: 0, top: 10, width: 100, height: 20 }],
      [b, { left: 0, top: 300, width: 100, height: 20 }],
      [scroller, { left: 0, top: 0, width: 200, height: 200 }],
    ]);
    const { tracker, measure } = setup(
      rects,
      new Map([
        [a, scroller],
        [b, scroller],
      ]),
    );
    tracker.attach("a", a, 0.5, 0.5);
    tracker.attach("b", b, 0.5, 0.5);
    measure.mockClear();
    tracker.pass();
    expect(tracker.point("a")?.visible).toBe(true);
    expect(tracker.point("b")?.visible).toBe(false);
    expect(measure.mock.calls.filter(([el]) => el === scroller)).toHaveLength(1);
  });

  it("occlusion reaches every visible pin, not only the first 60 (L1)", async () => {
    const modal = document.createElement("div");
    document.body.append(modal);
    const rects = new Map<Element, Rect>();
    const els: Element[] = [];
    for (let i = 0; i < 85; i++) {
      const el = document.createElement("p");
      document.body.append(el);
      rects.set(el, {
        left: 10 + (i % 10) * 90,
        top: 10 + Math.floor(i / 10) * 80,
        width: 50,
        height: 20,
      });
      els.push(el);
    }
    // A page modal covers everything.
    const { tracker, onSettle } = setup(rects, new Map(), () => modal);
    for (const [i, el] of els.entries()) tracker.attach(String(i), el, 0.5, 0.5);
    tracker.place("0", document.createElement("button"));
    tracker.pass();
    tracker.settle();
    // The first settle checks 60; the rest follow in the next settles without another pass.
    expect(onSettle.mock.lastCall?.[0]).toHaveLength(25);
    await vi.waitFor(() => expect(onSettle.mock.lastCall?.[0]).toEqual([]), { timeout: 2000 });
  });

  it("does not schedule when nothing fired", () => {
    const { tracker, measure, flush } = setup(new Map());
    tracker.pass();
    measure.mockClear();
    flush();
    expect(measure).not.toHaveBeenCalled();
  });
});

describe("clustering", () => {
  it("joins points within 24 px of a cluster's first member", () => {
    const c = clusterPoints([
      { id: "1", x: 100, y: 100 },
      { id: "2", x: 110, y: 105 },
      { id: "3", x: 123, y: 100 },
      { id: "4", x: 140, y: 100 },
      { id: "5", x: 400, y: 400 },
    ]);
    expect(c).toEqual([{ first: "1", members: ["1", "2", "3"] }]);
  });

  it("across a grid boundary", () => {
    expect(
      clusterPoints([
        { id: "a", x: 47, y: 47 },
        { id: "b", x: 49, y: 49 },
      ]),
    ).toEqual([{ first: "a", members: ["a", "b"] }]);
  });

  it("no clusters for spread pins", () => {
    expect(
      clusterPoints([
        { id: "a", x: 0, y: 0 },
        { id: "b", x: 100, y: 0 },
      ]),
    ).toEqual([]);
  });
});
