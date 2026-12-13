import { HOTKEY_PATTERN as SHARED_HOTKEY } from "@overmark/shared";
import { describe, expect, it } from "vitest";
import {
  CACHE_MAX_AGE,
  DEFAULT_HOTKEY,
  HOTKEY_PATTERN,
  matchHotkey,
  parseHotkey,
  resolveHints,
  takeInvite,
  takeThread,
} from "./parse";

// Widget design §11.2, loader: hotkey parsing and matching, hint and cache precedence, the
// invite token in all three URL forms.

const key = (o: Partial<KeyboardEvent>) =>
  ({
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    metaKey: false,
    code: "",
    key: "",
    repeat: false,
    ...o,
  }) as KeyboardEvent;

describe("hotkeys", () => {
  it("the loader's pattern is the shared one", () => {
    expect(HOTKEY_PATTERN.source).toBe(SHARED_HOTKEY.source);
    expect(HOTKEY_PATTERN.flags).toBe(SHARED_HOTKEY.flags);
  });

  it("parses combinations and refuses anything else", () => {
    expect(parseHotkey("Alt+Shift+O")).toEqual({ c: false, a: true, s: true, m: false, k: "O" });
    expect(parseHotkey("Ctrl+Meta+7")).toEqual({ c: true, a: false, s: false, m: true, k: "7" });
    for (const bad of [
      "",
      "O",
      "alt+O",
      "Alt+Shift+o",
      "Alt+Shift+F1",
      "Hyper+O",
      null,
      undefined,
    ]) {
      expect(parseHotkey(bad)).toBeNull();
    }
  });

  const h = parseHotkey(DEFAULT_HOTKEY) as NonNullable<ReturnType<typeof parseHotkey>>;

  it("matches by code, so macOS's Ø and other layouts still match", () => {
    expect(matchHotkey(h, key({ altKey: true, shiftKey: true, code: "KeyO", key: "Ø" }))).toBe(
      true,
    );
    expect(matchHotkey(h, key({ altKey: true, shiftKey: true, code: "KeyS", key: "O" }))).toBe(
      true,
    );
    expect(matchHotkey(h, key({ altKey: true, shiftKey: true, code: "KeyO", key: "o" }))).toBe(
      true,
    );
  });

  it("modifiers must match exactly; repeats are ignored", () => {
    expect(matchHotkey(h, key({ altKey: true, code: "KeyO", key: "o" }))).toBe(false);
    expect(matchHotkey(h, key({ altKey: true, shiftKey: true, ctrlKey: true, code: "KeyO" }))).toBe(
      false,
    );
    expect(matchHotkey(h, key({ altKey: true, shiftKey: true, code: "KeyP", key: "P" }))).toBe(
      false,
    );
    expect(matchHotkey(h, key({ altKey: true, shiftKey: true, code: "KeyO", repeat: true }))).toBe(
      false,
    );
  });

  it("digits match by Digit<N>", () => {
    const d = parseHotkey("Ctrl+Alt+5") as NonNullable<ReturnType<typeof parseHotkey>>;
    expect(matchHotkey(d, key({ ctrlKey: true, altKey: true, code: "Digit5", key: "∞" }))).toBe(
      true,
    );
    expect(matchHotkey(d, key({ ctrlKey: true, altKey: true, code: "Numpad5", key: "5" }))).toBe(
      true,
    );
    expect(matchHotkey(d, key({ ctrlKey: true, altKey: true, code: "Digit6", key: "6" }))).toBe(
      false,
    );
  });
});

describe("hints and the cached settings", () => {
  const now = 1_800_000_000_000;
  const cache = (o: object) =>
    JSON.stringify({ t: now - 1000, h: "Ctrl+Alt+K", b: 1, e: 0, s: 0, ...o });

  it("tag attributes: default hotkey, off, invalid falls back, button presence", () => {
    expect(resolveHints({}, null, now)).toEqual({
      hotkey: DEFAULT_HOTKEY,
      button: false,
      element: true,
      session: true,
    });
    expect(resolveHints({ hotkey: "off" }, null, now).hotkey).toBeNull();
    expect(resolveHints({ hotkey: "Ctrl+X" }, null, now).hotkey).toBe("Ctrl+X");
    expect(resolveHints({ hotkey: "nonsense" }, null, now).hotkey).toBe(DEFAULT_HOTKEY);
    expect(resolveHints({ button: "" }, null, now).button).toBe(true);
  });

  it("a cache younger than 7 days wins over the tag", () => {
    expect(resolveHints({ hotkey: "Ctrl+X" }, cache({}), now)).toEqual({
      hotkey: "Ctrl+Alt+K",
      button: true,
      element: false,
      session: false,
    });
    expect(resolveHints({}, cache({ h: 0 }), now).hotkey).toBeNull();
  });

  it("an old, future or unreadable cache is ignored", () => {
    const tag = { hotkey: "Ctrl+X" };
    expect(resolveHints(tag, cache({ t: now - CACHE_MAX_AGE - 1 }), now).hotkey).toBe("Ctrl+X");
    expect(resolveHints(tag, cache({ t: now + 60_000 }), now).hotkey).toBe("Ctrl+X");
    expect(resolveHints(tag, "{not json", now).hotkey).toBe("Ctrl+X");
    expect(resolveHints(tag, "null", now).hotkey).toBe("Ctrl+X");
  });
});

describe("invite token in the URL (§2.2)", () => {
  const T = "omi_abcdefghijklmnopqrstuvwxyz0123456789-_";

  it.each([
    [`https://shop.test/pricing#overmark-invite=${T}`, "https://shop.test/pricing"],
    [`https://shop.test/pricing?a=1#overmark-invite=${T}`, "https://shop.test/pricing?a=1"],
    [`https://shop.test/#/pricing?overmark-invite=${T}`, "https://shop.test/#/pricing"],
    [`https://shop.test/#/pricing?x=1&overmark-invite=${T}`, "https://shop.test/#/pricing?x=1"],
    [`https://shop.test/#/pricing?overmark-invite=${T}&x=1`, "https://shop.test/#/pricing?x=1"],
    [`https://shop.test/pricing?overmark-invite=${T}`, "https://shop.test/pricing"],
    [`https://shop.test/pricing?overmark-invite=${T}&b=2`, "https://shop.test/pricing?b=2"],
    [`https://shop.test/pricing?a=1&overmark-invite=${T}&b=2`, "https://shop.test/pricing?a=1&b=2"],
    [`https://shop.test/pricing?a=1&overmark-invite=${T}#top`, "https://shop.test/pricing?a=1#top"],
    [`https://shop.test/pricing?overmark-invite=${T}#top`, "https://shop.test/pricing#top"],
  ])("%s → token, and %s", (href, cleaned) => {
    expect(takeInvite(href)).toEqual({ token: T, cleaned });
  });

  it("ignores other parameters and short or foreign tokens", () => {
    expect(takeInvite("https://shop.test/?invite=omi_abcdefghijklmnopqrstuvwxyz")).toBeNull();
    expect(takeInvite("https://shop.test/#overmark-invite=omi_short")).toBeNull();
    expect(
      takeInvite("https://shop.test/#overmark-invite=omg_abcdefghijklmnopqrstuvwxyz"),
    ).toBeNull();
    expect(
      takeInvite("https://shop.test/#xovermark-invite=omi_abcdefghijklmnopqrstuvwxyz"),
    ).toBeNull();
  });
});

describe("thread link in the URL (dashboard design SA9)", () => {
  it.each([
    ["https://shop.test/pricing#overmark-thread=c_123-abc", "https://shop.test/pricing"],
    ["https://shop.test/#/pricing?overmark-thread=c_1", "https://shop.test/#/pricing"],
    ["https://shop.test/#/pricing?x=1&overmark-thread=c_1", "https://shop.test/#/pricing?x=1"],
    ["https://shop.test/pricing?overmark-thread=c_1&b=2", "https://shop.test/pricing?b=2"],
    ["https://shop.test/pricing?a=1&overmark-thread=c_1#top", "https://shop.test/pricing?a=1#top"],
  ])("%s → id, and %s", (href, cleaned) => {
    expect(takeThread(href)?.cleaned).toBe(cleaned);
    expect(takeThread(href)?.token).toMatch(/^c_/);
  });

  it("takes at most 64 id characters and nothing else", () => {
    expect(takeThread(`https://s.test/#overmark-thread=${"a".repeat(64)}`)?.token).toHaveLength(64);
    expect(takeThread("https://s.test/#overmark-thread=")).toBeNull();
    expect(takeThread("https://s.test/#overmark-thread=<script>")).toBeNull();
    expect(takeThread("https://s.test/#xovermark-thread=c_1")).toBeNull();
  });
});
