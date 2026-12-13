import { describe, expect, it, vi } from "vitest";
import { jumpTarget, pageKey, pageUrl, watchPage } from "./url";

// Widget design §11.2, URL: page keys, change detection, jump targets, non-http refused.

describe("page identity", () => {
  it("path and query decide; tracking, trailing slash and #section do not", () => {
    expect(pageKey("https://a.test/p/?utm_source=x#top")).toBe(pageKey("https://a.test/p"));
    expect(pageKey("https://a.test/p?id=5")).not.toBe(pageKey("https://a.test/p?id=6"));
    expect(pageKey("https://a.test/#/route")).toBe("/route?");
    expect(pageKey("javascript:alert(1)")).toBeNull();
    expect(pageKey("mailto:a@b.test")).toBeNull();
  });

  it("a very long URL is sent as origin and path", () => {
    const long = {
      href: `https://a.test/p?q=${"x".repeat(3000)}`,
      origin: "https://a.test",
      pathname: "/p",
    };
    expect(pageUrl(long)).toBe("https://a.test/p");
    expect(
      pageUrl({ href: "https://a.test/p?q=1", origin: "https://a.test", pathname: "/p" }),
    ).toBe("https://a.test/p?q=1");
  });

  it("a jump goes to the comment's page on the current origin", () => {
    expect(jumpTarget("https://staging.shop.test/a/b?id=2", "https://shop.test")).toBe(
      "https://shop.test/a/b?id=2",
    );
    expect(jumpTarget("https://shop.test/#/r", "https://shop.test")).toBe("https://shop.test/#/r");
    expect(jumpTarget("javascript:alert(1)", "https://shop.test")).toBeNull();
    expect(jumpTarget("https://u:p@shop.test/", "https://shop.test")).toBeNull();
  });
});

describe("watchPage", () => {
  function fakeWindow(nav: boolean) {
    const listeners = new Map<string, () => void>();
    const navListeners: (() => void)[] = [];
    const win = {
      location: { href: "https://a.test/one" },
      addEventListener: (t: string, fn: () => void) => listeners.set(t, fn),
      removeEventListener: (t: string) => listeners.delete(t),
      navigation: nav
        ? {
            addEventListener: (_: string, fn: () => void) => navListeners.push(fn),
            removeEventListener: () => navListeners.splice(0),
          }
        : undefined,
    };
    return { win, listeners, navListeners };
  }

  it("Navigation API: debounced 150 ms, only path or query changes count", () => {
    vi.useFakeTimers();
    const { win, navListeners } = fakeWindow(true);
    const seen: (string | null)[] = [];
    const stop = watchPage(
      win as unknown as Window,
      (key) => seen.push(key),
      globalThis as unknown as Window,
    );
    win.location.href = "https://a.test/one#section";
    navListeners[0]?.();
    vi.advanceTimersByTime(200);
    expect(seen).toEqual([]);
    win.location.href = "https://a.test/two";
    navListeners[0]?.();
    win.location.href = "https://a.test/three";
    navListeners[0]?.();
    vi.advanceTimersByTime(149);
    expect(seen).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(seen).toEqual(["/three?"]);
    stop();
    vi.useRealTimers();
  });

  it("without the Navigation API: polls every 500 ms and hears popstate", () => {
    vi.useFakeTimers();
    const { win, listeners } = fakeWindow(false);
    const seen: (string | null)[] = [];
    const stop = watchPage(
      win as unknown as Window,
      (key) => seen.push(key),
      globalThis as unknown as Window,
    );
    win.location.href = "https://a.test/two?id=5";
    vi.advanceTimersByTime(700);
    expect(seen).toEqual(["/two?id=5"]);
    win.location.href = "https://a.test/two?id=6";
    listeners.get("popstate")?.();
    vi.advanceTimersByTime(150);
    expect(seen).toEqual(["/two?id=5", "/two?id=6"]);
    stop();
    win.location.href = "https://a.test/after-stop";
    vi.advanceTimersByTime(2000);
    expect(seen).toHaveLength(2);
    vi.useRealTimers();
  });
});
