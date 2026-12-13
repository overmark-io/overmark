// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Intent, LoaderContext } from "./context";

// Widget design §11.2, loader: triggers, the invite token leaving the address bar with
// `history.state` kept, stored-session and hidden flags, queued `open()`, and the self-refresh
// after a failed bundle load, once. The loader runs at import, so each test re-imports it.

const PK = "pk_0123456789abcdefABCD";
const APP = "app.0123456789abcdef.js";
const BASE = "https://feedback.test";
const TOKEN = "omi_abcdefghijklmnopqrstuvwxyz012345";

type Script = HTMLScriptElement & { __om?: LoaderContext };

const g = globalThis as unknown as { __OM_APP__: string };
g.__OM_APP__ = APP;

function tag(attrs: Record<string, string> = {}) {
  const s = document.createElement("script");
  s.src = `${BASE}/w.js`;
  s.dataset.project = PK;
  for (const [k, v] of Object.entries(attrs)) s.setAttribute(k, v);
  document.body.append(s);
  return s;
}

async function load(attrs: Record<string, string> = {}) {
  tag(attrs);
  vi.resetModules();
  await import("./index");
}

const bundles = () =>
  [...document.head.querySelectorAll<Script>("script")].filter((s) => s.src.includes("/w/app."));
const ctx = () => bundles()[0]?.__om as LoaderContext;

const keydown = (o: KeyboardEventInit) => {
  const e = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...o });
  document.body.dispatchEvent(e);
  return e;
};

// Each import registers listeners on window and document; remove them between tests so an
// earlier loader never answers a later test's events.
const added: [
  EventTarget,
  string,
  EventListenerOrEventListenerObject,
  boolean | AddEventListenerOptions | undefined,
][] = [];
for (const target of [window, document] as EventTarget[]) {
  const original = target.addEventListener.bind(target);
  target.addEventListener = (type, fn, options) => {
    if (fn) added.push([target, type, fn, options]);
    original(type, fn, options);
  };
}

beforeEach(() => {
  for (const [target, type, fn, options] of added.splice(0))
    target.removeEventListener(type, fn, options);
  document.head.innerHTML = "";
  document.body.innerHTML = "";
  localStorage.clear();
  sessionStorage.clear();
  delete (window as { Overmark?: unknown }).Overmark;
  history.replaceState(null, "", "/");
  (window as { requestIdleCallback?: unknown }).requestIdleCallback = (fn: () => void) => fn();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("loader", () => {
  it("does nothing on load: no bundle, no host, only listeners and window.Overmark", async () => {
    await load();
    expect(bundles()).toHaveLength(0);
    expect(document.querySelector("[data-overmark]")).toBeNull();
    expect(typeof window.Overmark?.open).toBe("function");
  });

  it("refuses a tag without a valid public key", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await load({ "data-project": "nope" });
    expect(warn).toHaveBeenCalledOnce();
    expect(window.Overmark).toBeUndefined();
  });

  it("the hotkey loads the bundle once, with the context and the intent; preventDefault", async () => {
    await load();
    const e = keydown({ altKey: true, shiftKey: true, code: "KeyO", key: "Ø" });
    expect(e.defaultPrevented).toBe(true);
    expect(bundles()).toHaveLength(1);
    const s = bundles()[0] as Script;
    expect(s.src).toBe(`${BASE}/w/${APP}`);
    expect(s.async).toBe(true);
    expect(ctx()).toMatchObject({
      v: 1,
      pk: PK,
      base: BASE,
      hints: { hotkey: "Alt+Shift+O", button: false, theme: "auto" },
    });
    expect(ctx().intents).toEqual([{ reason: "hotkey", open: true }]);
    keydown({ altKey: true, shiftKey: true, code: "KeyO" });
    expect(bundles()).toHaveLength(1);
    expect(ctx().intents).toHaveLength(2);
  });

  it("copies the tag's nonce to the bundle's tag", async () => {
    await load({ nonce: "abc123" });
    window.Overmark?.open();
    expect(bundles()[0]?.nonce).toBe("abc123");
  });

  it("data-hotkey=off and another combination", async () => {
    await load({ "data-hotkey": "off" });
    keydown({ altKey: true, shiftKey: true, code: "KeyO" });
    expect(bundles()).toHaveLength(0);
    for (const [target, type, fn, options] of added.splice(0))
      target.removeEventListener(type, fn, options);
    document.head.innerHTML = "";
    document.body.innerHTML = "";
    delete (window as { Overmark?: unknown }).Overmark;
    await load({ "data-hotkey": "Ctrl+Shift+K" });
    keydown({ ctrlKey: true, shiftKey: true, code: "KeyK", key: "K" });
    expect(bundles()).toHaveLength(1);
  });

  it("element trigger: [data-overmark-open] and #overmark links, with a valid mode only; added later works", async () => {
    await load();
    const a = document.createElement("a");
    a.href = "#";
    a.dataset.overmarkOpen = "";
    a.dataset.overmarkMode = "bug";
    a.innerHTML = "<span>Report</span>";
    document.body.append(a);
    const click = new MouseEvent("click", { bubbles: true, cancelable: true });
    a.querySelector("span")?.dispatchEvent(click);
    expect(click.defaultPrevented).toBe(true);
    expect(ctx().intents).toEqual([{ reason: "element", open: true, mode: "bug" }]);
    const b = document.createElement("a");
    b.href = "/somewhere#overmark";
    b.dataset.overmarkMode = "Bad Mode!";
    document.body.append(b);
    b.click();
    expect(ctx().intents[1]).toEqual({ reason: "element", open: true });
    const plain = document.createElement("a");
    plain.href = "#elsewhere";
    document.body.append(plain);
    const other = new MouseEvent("click", { bubbles: true, cancelable: true });
    plain.dispatchEvent(other);
    expect(other.defaultPrevented).toBe(false);
  });

  it("#overmark at startup opens and leaves the URL without the hash, history.state kept", async () => {
    history.replaceState({ router: 7 }, "", "/page?x=1#overmark");
    await load();
    expect(location.href).toBe("http://localhost:3000/page?x=1");
    expect(history.state).toEqual({ router: 7 });
    expect(ctx().intents).toEqual([{ reason: "hash", open: true }]);
  });

  it("#overmark on hashchange opens too", async () => {
    await load();
    history.replaceState(null, "", "/#overmark");
    window.dispatchEvent(new HashChangeEvent("hashchange"));
    expect(ctx().intents).toEqual([{ reason: "hash", open: true }]);
    expect(location.hash).toBe("");
  });

  it.each([
    [`/pricing#overmark-invite=${TOKEN}`, "/pricing"],
    [`/#/pricing?overmark-invite=${TOKEN}&a=1`, "/#/pricing?a=1"],
    [`/pricing?a=1&overmark-invite=${TOKEN}`, "/pricing?a=1"],
  ])(
    "invite token in %s: kept for the tab, removed from the address bar, opens",
    async (path, cleaned) => {
      history.replaceState({ keep: true }, "", path);
      await load();
      expect(location.href).toBe(`http://localhost:3000${cleaned}`);
      expect(history.state).toEqual({ keep: true });
      expect(sessionStorage.getItem(`overmark:${PK}:i`)).toBe(TOKEN);
      expect(ctx().intents).toEqual([{ reason: "invite", open: true, token: TOKEN }]);
    },
  );

  it.each([
    ["/pricing#overmark-thread=c_abc", "/pricing"],
    ["/#/pricing?a=1&overmark-thread=c_abc", "/#/pricing?a=1"],
    ["/pricing?overmark-thread=c_abc&a=1", "/pricing?a=1"],
  ])(
    "thread link %s: removed from the address bar, opens that thread (SA9)",
    async (path, cleaned) => {
      history.replaceState({ keep: true }, "", path);
      await load();
      expect(location.href).toBe(`http://localhost:3000${cleaned}`);
      expect(history.state).toEqual({ keep: true });
      expect(ctx().intents).toEqual([{ reason: "hash", open: true, thread: "c_abc" }]);
    },
  );

  it("a thread link on an open page (hashchange) is taken too", async () => {
    history.replaceState(null, "", "/plain");
    await load();
    history.replaceState(null, "", "/plain#overmark-thread=c_x");
    window.dispatchEvent(new HashChangeEvent("hashchange"));
    expect(location.href).toBe("http://localhost:3000/plain");
    expect(ctx().intents).toEqual([{ reason: "hash", open: true, thread: "c_x" }]);
  });

  it("an invite link opened on a page that is already open (only the fragment changes) is taken too", async () => {
    history.replaceState({ keep: true }, "", "/plain");
    await load();
    expect(bundles()).toHaveLength(0);
    history.replaceState({ keep: true }, "", `/plain#overmark-invite=${TOKEN}`);
    window.dispatchEvent(new HashChangeEvent("hashchange"));
    expect(location.href).toBe("http://localhost:3000/plain");
    expect(history.state).toEqual({ keep: true });
    expect(sessionStorage.getItem(`overmark:${PK}:i`)).toBe(TOKEN);
    expect(ctx().intents).toEqual([{ reason: "invite", open: true, token: TOKEN }]);
  });

  it("with storage blocked the invite token still reaches the bundle, in the intent", async () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("blocked", "SecurityError");
    });
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new DOMException("blocked", "SecurityError");
    });
    history.replaceState(null, "", `/pricing#overmark-invite=${TOKEN}`);
    await load();
    expect(location.href).toBe("http://localhost:3000/pricing");
    expect(ctx().intents).toEqual([{ reason: "invite", open: true, token: TOKEN }]);
  });

  it("a pending invite in sessionStorage (reload during the name prompt) opens again", async () => {
    sessionStorage.setItem(`overmark:${PK}:i`, TOKEN);
    await load();
    expect(ctx().intents).toEqual([{ reason: "invite", open: true }]);
  });

  it("a stored session loads when idle, not opened; hidden with close() it does not", async () => {
    localStorage.setItem(`overmark:${PK}:s`, "{}");
    await load();
    expect(ctx().intents).toEqual([{ reason: "session", open: false }]);
    document.head.innerHTML = "";
    document.body.innerHTML = "";
    delete (window as { Overmark?: unknown }).Overmark;
    sessionStorage.setItem(`overmark:${PK}:h`, "1");
    await load();
    expect(bundles()).toHaveLength(0);
  });

  it("the button hint loads when idle", async () => {
    await load({ "data-button": "" });
    expect(ctx().intents).toEqual([{ reason: "button", open: false }]);
    expect(ctx().hints.button).toBe(true);
  });

  it("data-theme is passed on; anything else is auto", async () => {
    await load({ "data-theme": "dark" });
    window.Overmark?.open();
    expect(ctx().hints.theme).toBe("dark");
  });

  it("cached settings switch triggers off before anything loads", async () => {
    localStorage.setItem(
      `overmark:${PK}:c`,
      JSON.stringify({ t: Date.now(), h: 0, b: 0, e: 0, s: 0 }),
    );
    localStorage.setItem(`overmark:${PK}:s`, "{}");
    history.replaceState(null, "", "/#overmark");
    await load();
    keydown({ altKey: true, shiftKey: true, code: "KeyO" });
    const a = document.createElement("a");
    a.dataset.overmarkOpen = "";
    document.body.append(a);
    a.click();
    expect(bundles()).toHaveLength(0);
    expect(location.hash).toBe("#overmark");
    window.Overmark?.open();
    expect(bundles()).toHaveLength(1);
  });

  it("open() before the bundle is ready is queued; afterwards triggers go to the handle", async () => {
    await load();
    window.Overmark?.open({ mode: "idea" });
    window.Overmark?.open({ mode: "NOT valid" });
    expect(ctx().intents).toEqual([
      { reason: "api", open: true, mode: "idea" },
      { reason: "api", open: true },
    ]);
    const seen: Intent[] = [];
    const close = vi.fn();
    ctx().ready({ trigger: (i) => seen.push(i), close });
    keydown({ altKey: true, shiftKey: true, code: "KeyO" });
    window.Overmark?.close();
    expect(seen).toEqual([{ reason: "hotkey", open: true }]);
    expect(close).toHaveBeenCalledOnce();
  });

  it("close() before the bundle is ready drops queued intents and hides for the tab", async () => {
    await load();
    window.Overmark?.open();
    window.Overmark?.close();
    expect(ctx().intents).toHaveLength(0);
    expect(sessionStorage.getItem(`overmark:${PK}:h`)).toBe("1");
  });

  it("buffers page errors before the bundle is ready (at most 20), none after", async () => {
    await load();
    const fire = (type: string) => window.dispatchEvent(new Event(type));
    fire("error");
    fire("unhandledrejection");
    // An image that fails to load: an `error` event that does not bubble, seen in the capture
    // phase on window.
    const img = document.createElement("img");
    document.body.append(img);
    img.dispatchEvent(new Event("error"));
    window.Overmark?.open();
    const errs = ctx().e as Event[];
    expect(errs.map((e) => e.type)).toEqual(["error", "unhandledrejection", "error"]);
    expect(errs[2]?.target).toBe(img);
    for (let i = 0; i < 30; i++) fire("error");
    expect(errs).toHaveLength(20);
    errs.length = 0;
    ctx().ready({ trigger: () => {}, close: () => {} });
    fire("error");
    expect(errs).toHaveLength(0);
  });

  it("a second tag stays quiet", async () => {
    await load();
    const first = window.Overmark;
    tag();
    vi.resetModules();
    await import("./index");
    expect(window.Overmark).toBe(first);
  });

  it("a failed bundle load refreshes the loader once, with every data-* copied and data-resume", async () => {
    await load({ "data-theme": "light", "data-hotkey": "Ctrl+Shift+K" });
    window.Overmark?.open();
    const failed = bundles()[0] as Script;
    failed.onerror?.(new Event("error"));
    const fresh = [...document.head.querySelectorAll<HTMLScriptElement>("script")].find((s) =>
      s.src.includes("/w.js?v="),
    );
    expect(fresh).toBeDefined();
    expect(fresh?.src).toMatch(new RegExp(`^${BASE}/w\\.js\\?v=\\d+$`));
    expect(fresh?.dataset).toMatchObject({
      project: PK,
      theme: "light",
      hotkey: "Ctrl+Shift+K",
      resume: "api",
    });
    // The dead loader ignores its triggers from now on.
    keydown({ ctrlKey: true, shiftKey: true, code: "KeyK" });
    expect(bundles()).toHaveLength(1);
  });

  it("the refreshed loader resumes and does not refresh again", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    (window as { Overmark?: unknown }).Overmark = { open() {}, close() {} };
    await load({ "data-resume": "hotkey" });
    expect(ctx().intents).toEqual([{ reason: "hotkey", open: true }]);
    (bundles()[0] as Script).onerror?.(new Event("error"));
    expect(document.head.querySelectorAll('script[src*="w.js?v="]')).toHaveLength(0);
    expect(warn).toHaveBeenCalledOnce();
  });

  it("a resumed stored-session load stays closed", async () => {
    await load({ "data-resume": "session" });
    expect(ctx().intents).toEqual([{ reason: "session", open: false }]);
  });
});
