import { h, render } from "preact";
import { createClient } from "../api/client";
import { isFailure, messageFor } from "../api/errors";
import { keyStore, readJson } from "../core/storage";
import { createStore } from "../core/store";
import * as S from "../core/strings";
import type { Intent, LoaderContext } from "../loader/context";
import { createConnector } from "../session/connect";
import { type BootReason, createSession } from "../session/session";
import { App } from "../ui/App";
import type { AppContextValue } from "../ui/context";
import { NARROW, placeRoot, viewOf } from "../ui/frame";
import { mount } from "../ui/mount";
import { effective, parsePos, placement, posLabel, posName, vertical } from "../ui/position";
import type { PartDeps } from "./deps";
import type { Features } from "./features";
import { type AppState, initialState, setSession, setUi } from "./state";

// Boot of the bundle (widget design §1.3, §2, §4.2): mount, session, intents. `app/index.ts`
// runs the sanity checks first and calls this with the loader's context.

export interface StartOptions {
  ctx: LoaderContext;
  css: string;
  /** Part B: builds its features once the store, client, session and host exist. */
  part: (deps: PartDeps) => Features;
  /** Read once at boot, so page wrappers installed later do not affect us (§3.3). */
  win?: Window;
  /** The bundle's version, on the host as `data-overmark-version` for support. */
  version?: string;
}

export interface Started {
  store: ReturnType<typeof createStore<AppState>>;
  trigger(intent: Intent): void;
  close(): void;
}

export function startApp({ ctx, css, part, win = window, version }: StartOptions): Started {
  const doc = win.document;
  const fetchFn = win.fetch.bind(win);
  const setT = win.setTimeout.bind(win) as typeof setTimeout;
  const clearT = win.clearTimeout.bind(win) as typeof clearTimeout;
  const setI = win.setInterval.bind(win) as typeof setInterval;
  const clearI = win.clearInterval.bind(win) as typeof clearInterval;

  const local = keyStore(() => win.localStorage, ctx.pk);
  const tab = keyStore(() => win.sessionStorage, ctx.pk);
  const theme = (ctx.hints.theme ?? "auto") as AppState["ui"]["theme"];
  const store = createStore<AppState>(initialState(theme));
  const prefs = readJson<{ pins?: number; resolved?: number }>(local, "p");
  setUi(store, {
    pinsVisible: prefs?.pins !== 0,
    showResolved: prefs?.resolved === 1,
  });

  const api = createClient({
    base: ctx.base,
    pk: ctx.pk,
    fetch: fetchFn,
    setTimeout: setT,
    clearTimeout: clearT,
  });

  let channel: BroadcastChannel | null = null;
  try {
    channel = new BroadcastChannel(`overmark:${ctx.pk}`);
  } catch {}

  let toastId = 0;
  // The toast is `role="status"` itself, so it is not also put into the live region.
  const toast = (text: string) => setUi(store, { toast: { id: ++toastId, text } });

  const session = createSession({
    store,
    api,
    local,
    tab,
    origin: win.location.origin,
    now: () => Date.now(),
    probe: async () => {
      // The loader is CORS-open: if it answers, the instance is up and refused only us.
      try {
        const res = await fetchFn(`${ctx.base}/w.js`, {
          method: "HEAD",
          mode: "cors",
          credentials: "omit",
          cache: "no-store",
        });
        return res.ok;
      } catch {
        return false;
      }
    },
    broadcast: () => channel?.postMessage({ type: "session" }),
    warn: (m) => console.warn(m),
    toast,
  });

  const connector = createConnector({
    store,
    api,
    session,
    base: ctx.base,
    pk: ctx.pk,
    win,
    setInterval: setI,
    clearInterval: clearI,
    setTimeout: setT,
    clearTimeout: clearT,
  });

  const m = mount(doc, css);
  if (version) m.host.setAttribute("data-overmark-version", version);
  m.setTheme(theme);
  // The toolbar's position (§14): the person's own choice (key `t`) wins over the site's
  // `data-position` on the script tag; an unknown value is ignored, like a bad `data-theme`.
  const tag = doc.querySelector<HTMLScriptElement>(`script[data-project="${ctx.pk}"]`);
  setUi(store, {
    rtl: m.rtl,
    place: parsePos(local.get("t")) ?? parsePos(tag?.dataset.position),
  });

  // Cleared first, so the same text twice is announced twice.
  const announce = (text: string) => {
    setUi(store, { announce: "" });
    setT(() => setUi(store, { announce: text }), 30);
  };
  const listeners: ((m: unknown) => void)[] = [];
  channel?.addEventListener("message", (e) => {
    for (const fn of listeners) fn(e.data);
  });
  const features = part({
    base: ctx.base,
    pk: ctx.pk,
    store,
    api,
    session,
    win: win as Window & typeof globalThis,
    host: m.host,
    root: m.root,
    container: m.container,
    local,
    tab,
    toast,
    announce,
    broadcast: (message) => channel?.postMessage(message),
    onBroadcast: (fn) => listeners.push(fn),
    focusToolbar: () => requestFocus(),
    now: () => Date.now(),
    fail(error, during, context) {
      if (!isFailure(error)) throw error;
      session.onFailure(error, during);
      return Object.assign(error, { text: messageFor(error, context) });
    },
  });

  let focusToolbar: (() => void) | null = null;
  /** Focus asked for before the toolbar was drawn: done when it registers. */
  let wantFocus = false;
  const requestFocus = () => {
    if (focusToolbar) focusToolbar();
    else wantFocus = true;
  };
  let booted: Promise<void> | null = null;
  let bootFailed = false;
  const infoOnce = new Set<string>();

  const boot = (reason: BootReason) => {
    if (!booted || bootFailed) {
      bootFailed = false;
      booted = session.boot(reason).then(() => {
        bootFailed = store.get().session.status === "unavailable";
        applyLauncher();
      });
    }
    return booted;
  };

  const applyLauncher = () => {
    const t = store.get().session.triggers;
    setUi(store, { launcher: Boolean(t?.floatingButton) });
  };

  const focusInside = () => {
    const active = doc.activeElement;
    return active === m.host;
  };

  /** Show the widget and move focus into it once it is drawn. */
  const show = (focus: boolean) => {
    tab.remove("h");
    setUi(store, { shown: true });
    if (focus) setT(requestFocus, 0);
  };

  const hide = () => {
    setUi(store, { shown: false, layer: "none" });
    tab.set("h", "1");
    features.onHide();
    // Focus back to the page.
    if (focusInside()) (doc.activeElement as HTMLElement | null)?.blur();
  };

  const allowed = (intent: Intent): boolean => {
    const t = store.get().session.triggers;
    if (!t) return true;
    const off = (what: string) => {
      if (!infoOnce.has(what)) {
        infoOnce.add(what);
        console.info(S.infoTriggerOff(what));
      }
      return false;
    };
    switch (intent.reason) {
      case "hotkey":
        return t.hotkey.enabled || off("The hotkey");
      case "element":
      case "hash":
        return t.element || off("Opening from page elements");
      case "api":
        return t.jsApi || off("The JavaScript API");
      case "invite":
        return t.inviteLink;
      default:
        return true;
    }
  };

  const trigger = async (intent: Intent) => {
    // An invite token from the loader (§2.2): also when storage is blocked, and for a link opened
    // on a page whose widget already booted (then the session boots again to look it up).
    if (intent.token) {
      tab.set("i", intent.token);
      booted = null;
    }
    if (intent.open) {
      const wasShown = store.get().ui.shown;
      // An explicit trigger shows the loading toolbar at once (§4.1 `loading`), unless the
      // project has switched that trigger off (known from an earlier boot).
      if (!wasShown && store.get().session.status === "loading" && allowed(intent)) {
        tab.remove("h");
        setUi(store, { shown: true });
      }
      await boot(intent.reason === "session" ? "session" : "explicit");
      if (!allowed(intent)) {
        if (!wasShown) setUi(store, { shown: false });
        return;
      }
      // Hotkey while open: focus outside → focus the toolbar; focus inside → hide (§2.1).
      if (intent.reason === "hotkey" && wasShown) {
        if (features.hotkey()) return;
        if (focusInside()) hide();
        else requestFocus();
        return;
      }
      if (intent.mode) setUi(store, { mode: intent.mode });
      show(true);
      if (intent.thread) features.thread(intent.thread);
      return;
    }
    // Not opened: a stored session or the button hint, loaded when idle.
    await boot(intent.reason === "session" ? "session" : "idle");
    const s = store.get();
    if (tab.get("h")) return;
    if (
      intent.reason === "session" &&
      s.session.status === "signedIn" &&
      s.session.triggers?.storedSession
    ) {
      setUi(store, { shown: true });
    } else if (
      intent.reason === "session" &&
      s.session.status === "ended" &&
      s.session.triggers?.storedSession
    ) {
      // The session was refused at boot: say so (§4.2 step 2).
      setUi(store, { shown: true });
    }
  };

  const value: AppContextValue = {
    store,
    session,
    connector,
    api,
    features,
    base: ctx.base,
    hide,
    open: () => void trigger({ reason: "api", open: true }),
    move(to) {
      local.set("t", posName(to));
      setUi(store, { place: to });
      announce(S.movedTo(posLabel(to)));
    },
    setPins(visible) {
      setUi(store, { pinsVisible: visible, announce: visible ? S.showPins : S.hidePins });
    },
    registerToolbar(fn) {
      focusToolbar = fn;
      if (fn && wantFocus) {
        wantFocus = false;
        fn();
      }
    },
    persistent: local.persistent,
  };

  render(h(App, { value }), m.container);

  // Escape inside the widget with nothing of part B open: hide card or return focus to the page.
  m.container.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || e.defaultPrevented) return;
    if (features.escape()) {
      e.preventDefault();
      return;
    }
    const s = store.get();
    if (s.ui.shown && s.session.status !== "signedIn" && s.session.status !== "publicAnon") {
      e.preventDefault();
      hide();
      return;
    }
    (doc.activeElement as HTMLElement | null)?.blur();
  });

  // Another tab changed the session (§4.5).
  win.addEventListener("storage", (e) => {
    if (e.key === `overmark:${ctx.pk}:s`) void session.reread();
  });
  channel?.addEventListener("message", (e) => {
    if ((e.data as { type?: string } | null)?.type === "session") void session.reread();
  });

  // The root covers what the person sees (§10.3, deviation C3): a page wider than a phone's
  // screen, pinch-zoom and the on-screen keyboard all change the visual viewport, not the layout
  // viewport. Written at once in the event, so the toolbar moves in the same frame as the page.
  let view = "";
  const onView = () => {
    const v = viewOf(win);
    const key = `${v.x},${v.y},${v.w},${v.h},${v.s}`;
    if (key === view) return;
    view = key;
    placeRoot(m.container, v);
    const narrow = v.w < NARROW;
    if (store.get().ui.narrow !== narrow) setUi(store, { narrow });
  };
  onView();
  win.visualViewport?.addEventListener("resize", onView);
  win.visualViewport?.addEventListener("scroll", onView);
  win.addEventListener("resize", onView);

  // Role changes are seen when the tab comes back after a minute (§4.7).
  let hiddenAt = 0;
  doc.addEventListener("visibilitychange", () => {
    if (doc.hidden) hiddenAt = Date.now();
    else if (hiddenAt && Date.now() - hiddenAt > 60_000) void session.refresh();
  });

  store.subscribe((next, prev) => {
    if (next.session.status !== prev.session.status) {
      features.onSession();
      if (next.session.status === "signedIn" && prev.session.connect.state === "redeeming") {
        toast(S.signedInAs(next.session.actor?.name ?? ""));
      }
      // Leaving a card for the toolbar: focus follows, so keyboard users are not dropped.
      const card = (st: string) => st !== "signedIn" && st !== "publicAnon" && st !== "loading";
      if (next.ui.shown && card(prev.session.status) && !card(next.session.status)) {
        focusToolbar = null;
        wantFocus = true;
      }
    }
  });

  setSession(store, { memoryOnly: !local.persistent });

  // Where the toolbar is drawn, written on the root at once (so a drop moves it in the same
  // frame): the custom properties of `placement()` and the class `v` for a vertical toolbar.
  let placed = "";
  const place = () => {
    const { ui } = store.get();
    const pos = effective(ui.place, ui.narrow, ui.rtl, !ui.shown && ui.launcher);
    const key = `${posName(pos)}${ui.narrow}`;
    if (key === placed) return;
    placed = key;
    for (const [k, v] of Object.entries(placement(pos, ui.narrow))) {
      m.container.style.setProperty(k, v);
    }
    m.container.classList.toggle("v", vertical(pos.side));
    setUi(store, { pos });
  };
  place();
  store.subscribe(place);

  // The pins and "Show resolved" switches are kept per browser (§4.5 key `p`).
  store.subscribe((n, p) => {
    if (n.ui.pinsVisible !== p.ui.pinsVisible || n.ui.showResolved !== p.ui.showResolved) {
      local.set("p", JSON.stringify({ pins: +n.ui.pinsVisible, resolved: +n.ui.showResolved }));
    }
  });

  return {
    store,
    trigger: (intent) => void trigger(intent),
    close: hide,
  };
}
