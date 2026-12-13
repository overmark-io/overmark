import { describe, expect, it } from "vitest";
import { createStore } from "./store";

describe("store", () => {
  it("replaces state, notifies with next and previous, unsubscribes", () => {
    const s = createStore({ a: 1, b: { c: 2 } });
    const before = s.get();
    const seen: [number, number][] = [];
    const off = s.subscribe((next, prev) => seen.push([next.a, prev.a]));
    s.set({ a: 2 });
    s.set((st) => ({ a: st.a + 1 }));
    off();
    s.set({ a: 10 });
    expect(seen).toEqual([
      [2, 1],
      [3, 2],
    ]);
    expect(before).toEqual({ a: 1, b: { c: 2 } });
    expect(s.get().b).toBe(before.b);
  });
});
