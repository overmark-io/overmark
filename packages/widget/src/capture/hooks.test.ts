import { describe, expect, it, vi } from "vitest";
import type { LoaderContext } from "../loader/context";
import { installHooks, ring } from "./hooks";

// Screenshots design §6.1, §10.1: a ring of 100, the loader's early events first and in order,
// the original console still called, a frozen console tolerated.

function fakeWin(consoleObj: Partial<Console>) {
  const listeners: [string, (e: Event) => void][] = [];
  return {
    win: {
      console: consoleObj,
      addEventListener: (t: string, fn: (e: Event) => void) => listeners.push([t, fn]),
    } as unknown as Window & typeof globalThis,
    fire: (type: string, e: Event) => {
      for (const [t, fn] of listeners) if (t === type) fn(e);
    },
  };
}

const ctx = (e: Event[] = []) => ({ e }) as unknown as LoaderContext;

describe("console hooks", () => {
  it("adopts the loader's events first, then console calls and events; ring of 100", () => {
    ring.length = 0;
    const error = vi.fn();
    const warn = vi.fn();
    const { win, fire } = fakeWin({ error, warn });
    const early = [new Event("error"), new Event("unhandledrejection")];
    const c = ctx([...early]);
    installHooks(win, c);
    expect(c.e).toEqual([]);
    win.console.error("boom", 1);
    win.console.warn("careful");
    const later = new Event("unhandledrejection");
    fire("unhandledrejection", later);
    expect(error).toHaveBeenCalledWith("boom", 1);
    expect(warn).toHaveBeenCalledWith("careful");
    expect(ring[0]).toBe(early[0]);
    expect(ring[1]).toBe(early[1]);
    expect(ring[2]).toEqual(["error", expect.any(Number), ["boom", 1]]);
    expect(ring[3]).toEqual(["warn", expect.any(Number), ["careful"]]);
    expect(ring[4]).toBe(later);
    for (let i = 0; i < 150; i++) win.console.error(i);
    expect(ring).toHaveLength(100);
    expect(ring.at(-1)).toEqual(["error", expect.any(Number), [149]]);
  });

  it("a frozen console does not throw; events are still kept", () => {
    ring.length = 0;
    const frozen = Object.freeze({ error: () => {}, warn: () => {} });
    const { win, fire } = fakeWin(frozen);
    expect(() => installHooks(win, ctx())).not.toThrow();
    fire("error", new Event("error"));
    expect(ring).toHaveLength(1);
  });
});
