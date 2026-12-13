import type { WidgetSession } from "@overmark/shared";
import { fromBody, type MentionModel, toBody } from "@overmark/shared/mention-ranges";
import { h } from "preact";
import { useEffect, useLayoutEffect, useRef } from "preact/hooks";
import { captureContext, offsetsFor, type Pick } from "../anchor/capture";
import { isFailure, messageFor } from "../api/errors";
import { ring } from "../capture/hooks";
import { loadCapture } from "../capture/load";
import type { ShotState } from "../capture/types";
import { useStore } from "../core/store";
import * as S from "../core/strings";
import { cleanMultiLine, cleanSingleLine } from "../core/text";
import { pageKey, watchPage } from "../core/url";
import { createInbox } from "../inbox/inbox";
import { createPeople } from "../mentions/people";
import { HintBar } from "../pick/HintBar";
import { PickOverlay } from "../pick/Outline";
import { startPick } from "../pick/pick";
import { clusterPoints } from "../pins/cluster";
import { PinLayer } from "../pins/PinLayer";
import { createTracker } from "../pins/tracker";
import { createPageThreads, openCount, patchComment } from "../threads/page";
import { createThreadActions } from "../threads/thread";
import { Composer } from "../ui/Composer";
import { NARROW, onScreen, toLocal, viewOf } from "../ui/frame";
import { Panel } from "../ui/Panel";
import { PartContext, type PartValue } from "../ui/part";
import { placeBeside } from "../ui/place";
import { Thread } from "../ui/Thread";
import type { PartDeps } from "./deps";
import type { Features } from "./features";
import { emptyThread, setUi } from "./state";

// Part B (widget design §5–§8): pick mode, the composer, pins, threads, the panel and the inbox,
// wired to the boot through `Features`. Controllers hold the logic; components only render.

interface Follower {
  el: HTMLElement;
  source: () => { x: number; y: number; visible: boolean } | null;
  size: { w: number; h: number };
  written: string | null;
}

export function createPart(deps: PartDeps): Features {
  const { store, win, root } = deps;
  const doc = win.document;
  const motionQuery = win.matchMedia?.("(prefers-reduced-motion: reduce)") ?? null;
  // The layout follows the visual viewport's width, not the layout viewport's (§10.3, C3).
  const wide = () => viewOf(win).w >= NARROW;
  const reducedMotion = () => motionQuery?.matches ?? false;

  const followers = new Map<string, Follower>();
  const ro =
    typeof win.ResizeObserver === "function"
      ? new win.ResizeObserver((entries) => {
          for (const e of entries) {
            const box = e.borderBoxSize[0];
            for (const f of followers.values()) {
              if (f.el === e.target && box) f.size = { w: box.inlineSize, h: box.blockSize };
            }
          }
          tracker.schedule();
        })
      : null;

  /** Popovers and the composer follow their pin in the tracker's pass (writes only). */
  const positionFollowers = () => {
    const v = viewOf(win);
    for (const f of followers.values()) {
      let next = "";
      if (v.w >= NARROW) {
        const p = f.source();
        if (p) {
          // The root is the visual viewport: from client coordinates into the root's.
          const at = placeBeside(
            toLocal(v, p.x, p.y),
            f.size,
            v,
            undefined,
            store.get().ui.pos.side,
          );
          next = `translate3d(${at.x}px, ${at.y}px, 0)`;
        }
      }
      if (next === f.written) continue;
      f.written = next;
      if (next) {
        f.el.style.setProperty("transform", next);
        f.el.classList.add("placed");
      } else {
        f.el.style.removeProperty("transform");
        f.el.classList.toggle("placed", !wide());
      }
    }
  };

  const tracker = createTracker({
    win,
    host: deps.host,
    onPass: positionFollowers,
    onBox: (id, boxed) => {
      const st = store.get().anchors.get(id);
      if (st !== "attached" && st !== "hidden") return;
      const next = boxed ? "attached" : "hidden";
      if (st !== next) store.set((s) => ({ anchors: new Map(s.anchors).set(id, next) }));
    },
    onSettle: (points) => {
      const s = store.get();
      const pinned = points.filter((p) => {
        const c = s.page.threads.get(p.id);
        return c && (c.status !== "resolved" || s.ui.showResolved);
      });
      pinned.sort((a, b) => s.page.order.indexOf(a.id) - s.page.order.indexOf(b.id));
      const clusters = clusterPoints(pinned);
      const key = (cs: typeof clusters) => cs.map((c) => c.members.join(",")).join("|");
      if (key(clusters) !== key(s.clusters)) {
        store.set({ clusters });
        tracker.setClustered(new Set(clusters.flatMap((c) => c.members)));
      }
    },
  });

  const page = createPageThreads(deps, tracker);
  const thread = createThreadActions(deps);
  const inbox = createInbox(deps);
  const people = createPeople(deps.api);
  const drafts = new Map<string, MentionModel>();
  let pick: Pick | null = null;
  let opener: HTMLElement | null = null;

  const signedIn = () => store.get().session.status === "signedIn";
  const layer = () => store.get().ui.layer;

  const rememberOpener = () => {
    const a = root.activeElement as HTMLElement | null;
    if (a && a !== deps.container) opener = a;
  };
  /** Back to what opened the layer; if that is gone, to the toolbar (§10.6). */
  const restoreFocus = () => {
    const target = opener;
    opener = null;
    win.setTimeout(() => {
      if (target?.isConnected) target.focus({ preventScroll: true });
      else deps.focusToolbar();
    }, 0);
  };

  const cancelPick = (refocus = true) => {
    if (layer() !== "pick") return;
    setUi(store, { layer: "none" });
    if (refocus) {
      deps.announce(S.pickCancelled);
      restoreFocus();
    }
  };

  const startPicking = () => {
    if (!signedIn() && store.get().session.status !== "publicAnon") return;
    rememberOpener();
    closeComposer(false);
    store.set((s) => ({ thread: emptyThread(), ui: { ...s.ui, layer: "pick" } }));
    deps.announce(S.pickAnnounce);
  };

  const capture = () => store.get().session.config?.settings.capture;
  /** The screenshot being taken: Comment pressed meanwhile waits for it (at most its deadline). */
  let shooting: Promise<unknown> | undefined;
  const setShot = (shot: ShotState | null) =>
    store.set((s) => (s.composer ? { composer: { ...s.composer, shot } } : {}));

  /**
   * The screenshot of a pick (screenshots design §4.2): what is on screen is read now, the chunk
   * draws it while the composer opens. A page change or a new pick drops a late result.
   */
  const startShot = (p: Pick | null) => {
    if (!capture()?.screenshots) return;
    const r = p?.el.getBoundingClientRect();
    const view = {
      x: win.scrollX,
      y: win.scrollY,
      w: win.innerWidth,
      h: win.innerHeight,
      r: r ? { x: r.left, y: r.top, w: r.width, h: r.height } : null,
      p: p?.point ?? null,
    };
    setShot({ s: "busy" });
    const own = store.get().composer;
    const done = (next: ShotState) => store.get().composer === own && setShot(next);
    shooting = loadCapture(deps.base)
      .then((m) =>
        m.shoot(win, {
          host: deps.host,
          root,
          view,
          mask: capture()?.maskInputs !== false,
          pk: deps.pk,
        }),
      )
      .then(
        (res) => done(res.ok ? { s: "ready", v: res.shot } : { s: "failed", why: res.reason }),
        () => done({ s: "failed", why: "failed" }),
      );
  };

  const compose = (p: Pick | null, shoot = true) => {
    pick = p;
    if (p) {
      const off = offsetsFor(p.el.getBoundingClientRect(), p.point);
      tracker.attach("draft", p.el, off.offsetX, off.offsetY);
    } else tracker.detach("draft");
    store.set((s) => ({
      composer: { target: p ? "pick" : "page" },
      ui: { ...s.ui, layer: "none" },
    }));
    if (shoot) startShot(p);
  };

  function closeComposer(refocus = true) {
    if (!store.get().composer) return;
    pick = null;
    tracker.detach("draft");
    store.set({ composer: null });
    if (refocus) restoreFocus();
  }

  const draftKey = () => `page:${pageKey(win.location.href) ?? ""}`;

  async function submit(model: MentionModel, name: string | null): Promise<string | null> {
    const body = cleanMultiLine(toBody(model), 10_000);
    if (!body) return null;
    // A public guest is created with the first comment (§4.4).
    if (store.get().session.status === "publicAnon") {
      const n = cleanSingleLine(name ?? "", 80);
      if (!n) return S.enterName;
      try {
        const created = await deps.api.request<WidgetSession>("POST", "/session", {
          body: { name: n },
          anonymous: true,
        });
        deps.session.adopt(created, "guest");
      } catch (error) {
        if (!isFailure(error)) throw error;
        if (error.code === "captcha_required") return S.paused;
        return messageFor(error);
      }
    }
    const context = captureContext(win, pick, store.get().ui.mode);
    if (store.get().composer?.shot?.s === "busy") await shooting;
    const shot = store.get().composer?.shot;
    // Console entries, formatted and redacted by the chunk (screenshots design §6.5).
    if (capture()?.console && ring.length) {
      context.consoleLogs = await loadCapture(deps.base).then(
        (m) => m.formatLogs(ring, deps.base, deps.host),
        () => undefined,
      );
    }
    const key = draftKey();
    // The draft goes only once the server has the comment (§7.3: text kept on failure).
    const el = pick?.el ?? null;
    const before = new Set(store.get().page.local.map((l) => l.id));
    const sending = page.send(body, context, el, shot?.s === "ready" ? shot.v : undefined);
    const id = store.get().page.local.find((l) => !before.has(l.id))?.id;
    closeComposer();
    void sending.then((ok) => {
      if (ok) dropDraft(key, body);
      // A whole-page comment has no pin to turn red: show its "Not sent" row instead.
      else if (!el && id && !store.get().thread.id && !store.get().composer) {
        if (store.get().page.local.some((l) => l.id === id)) openLocal(id);
      }
    });
    return null;
  }

  /** Forget the page's draft if it is still the text that was sent (not a newer one). */
  const dropDraft = (key: string, body: string) => {
    const d = drafts.get(key);
    if (d && cleanMultiLine(toBody(d), 10_000) === body) drafts.delete(key);
  };

  const retryLocal = (id: string) => {
    const l = store.get().page.local.find((x) => x.id === id);
    const key = draftKey();
    if (l) void page.retry(id).then((ok) => ok && dropDraft(key, l.body));
  };

  const discardLocal = (id: string) => {
    const l = store.get().page.local.find((x) => x.id === id);
    if (l) dropDraft(draftKey(), l.body);
    page.discard(id);
    deps.focusToolbar();
  };

  /** A pending or "Not sent" pin: its row at the top of "This page" (§7.3). */
  const openLocal = (id: string) => {
    rememberOpener();
    cancelPick(false);
    closeComposer(false);
    store.set((s) => ({
      thread: emptyThread(),
      ui: { ...s.ui, panelOpen: true, panelTab: "page" },
    }));
    win.setTimeout(() => {
      root.querySelector<HTMLElement>(`[data-local="${id}"] button`)?.focus();
    }, 0);
  };

  const openPanel = (tab: "page" | "inbox") => {
    const ui = store.get().ui;
    if (ui.panelOpen && ui.panelTab === tab && !store.get().thread.id) {
      closePanel();
      return;
    }
    rememberOpener();
    cancelPick(false);
    closeComposer(false);
    store.set((s) => ({
      thread: emptyThread(),
      ui: { ...s.ui, panelOpen: true, panelTab: tab },
    }));
    if (tab === "inbox") void inbox.refreshCounts();
  };

  function closePanel() {
    store.set((s) => ({
      thread: s.thread.docked ? emptyThread() : s.thread,
      ui: { ...s.ui, panelOpen: false },
    }));
    restoreFocus();
  }

  const openThread = (id: string, opts: { fromPin?: boolean; missing?: string } = {}) => {
    const s = store.get();
    const st = s.anchors.get(id);
    const c = s.page.threads.get(id);
    const pinned =
      st === "attached" &&
      c &&
      (c.status !== "resolved" || s.ui.showResolved) &&
      s.ui.pinsVisible &&
      tracker.has(id);
    if (!opts.fromPin || !opener) rememberOpener();
    closeComposer(false);
    cancelPick(false);
    if (pinned) {
      const el = tracker.element(id);
      const pt = tracker.point(id);
      if (el && (!pt?.visible || !wide())) {
        if (wide())
          el.scrollIntoView({ block: "center", behavior: reducedMotion() ? "auto" : "smooth" });
        else if (pt) {
          // Narrow: the pin goes to the top third, above the sheet (§10.3).
          win.scrollBy({
            top: pt.y - viewOf(win).y - onScreen(viewOf(win)).h / 3,
            behavior: reducedMotion() ? "auto" : "smooth",
          });
        } else el.scrollIntoView({ block: "start" });
      }
      // Wide: the panel stays open beside a pinned thread only when the thread came from it.
      if (opts.fromPin) setUi(store, { panelOpen: false });
    } else setUi(store, { panelOpen: true });
    void thread.open(id, !pinned, opts.missing);
  };

  const closeThread = () => {
    thread.close();
    restoreFocus();
  };

  const value: PartValue = {
    tracker,
    page,
    thread,
    inbox,
    people,
    win,
    host: deps.host,
    startPick: startPicking,
    cancelPick: () => cancelPick(),
    compose: (p) => compose(p),
    setShot,
    drawShot(el, shot) {
      void loadCapture(deps.base).then(
        (m) => m.slot(el, shot, { set: setShot, mask: capture()?.maskInputs !== false }),
        () => {},
      );
    },
    drawThumb(el, s, id) {
      const load = () =>
        deps.api.request<Blob>("GET", `/attachments/${s.id}`, { blob: true }).catch((e) => {
          throw deps.fail(e, "read").status;
        });
      // Remove from the lightbox (R-fixes 10); the chunk asks first and names the outcome. A 404
      // (already gone, or the thread is) refetches the thread, which says which.
      const remove =
        id &&
        ((said: string) =>
          deps.api.request("DELETE", `/comments/${id}/screenshot`).then(
            () => {
              patchComment(deps.store, id, (x) => ({ ...x, screenshot: null }));
              deps.announce(said);
              return null;
            },
            (e) => {
              const f = deps.fail(e, "write");
              if (f.status !== 404) return f.text;
              void thread.refresh();
              return null;
            },
          ));
      void loadCapture(deps.base).then(
        (m) => m.thumb(el, s, load, remove || undefined),
        () => {},
      );
    },
    closeComposer: () => closeComposer(),
    submit,
    retryLocal,
    discardLocal,
    openLocal,
    draft: (key) => drafts.get(key) ?? null,
    setDraft: (key, m) => {
      if (m) drafts.set(key, m);
      else drafts.delete(key);
    },
    openPanel,
    closePanel,
    openThread,
    closeThread,
    follow(key, el, source) {
      const prev = followers.get(key);
      if (prev) ro?.unobserve(prev.el);
      if (!el) {
        followers.delete(key);
        return;
      }
      // One read when the layer appears; afterwards the ResizeObserver keeps the size.
      followers.set(key, {
        el,
        source,
        size: { w: el.offsetWidth, h: el.offsetHeight },
        written: null,
      });
      ro?.observe(el);
      tracker.pass();
    },
    reducedMotion,
  };

  // ── Session, page and visibility ──────────────────────────────────────────────────────────

  let stopWatch: (() => void) | null = null;
  let active = false;

  const activate = () => {
    if (active) return;
    active = true;
    tracker.start();
    inbox.start();
    void page.load();
    void inbox.refreshCounts();
    stopWatch = watchPage(win, () => {
      // Another page (§2.4): pick cancelled, composer closed (draft kept), thread closed.
      cancelPick(false);
      closeComposer(false);
      thread.close();
      void page.load();
    });
  };

  const deactivate = (keepComposer: boolean) => {
    if (!active) return;
    active = false;
    stopWatch?.();
    stopWatch = null;
    inbox.stop();
    inbox.reset();
    page.stop();
    page.reset();
    people.clear();
    if (!keepComposer) closeComposer(false);
    cancelPick(false);
    store.set((s) => ({
      thread: emptyThread(),
      clusters: [],
      ui: { ...s.ui, panelOpen: false, layer: "none" },
    }));
  };

  const sync = () => {
    const s = store.get();
    if (s.ui.shown && s.session.status === "signedIn") activate();
    else deactivate(s.session.status === "ended" || s.session.status === "publicAnon");
    if (!s.ui.shown) tracker.stop();
    else if (active) tracker.start();
  };

  store.subscribe((next, prev) => {
    if (next.ui.shown !== prev.ui.shown || next.session.status !== prev.session.status) sync();
    if (
      next.ui.pinsVisible !== prev.ui.pinsVisible ||
      next.ui.showResolved !== prev.ui.showResolved
    ) {
      tracker.schedule();
    }
  });

  inbox.onTotalChange(() => {
    void page.load();
    if (store.get().thread.id) void thread.refresh();
  });
  thread.onActivity(() => inbox.soon());
  // Signed out while sending: the text goes back into the composer, which says so (§4.1).
  page.onEnded((l) => {
    drafts.set(draftKey(), fromBody(l.body, []));
    compose(l.el?.isConnected ? { el: l.el, point: null } : null, false);
    if (l.shot) setShot({ s: "ready", v: l.shot });
  });
  // A thread link (SA9) opens like an inbox jump on arrival: once this page's threads are in.
  let linked: string | null = null;
  page.onLoaded(() => {
    const id = linked ?? inbox.takeJump();
    const fromLink = linked !== null;
    linked = null;
    if (id) openThread(id, { missing: fromLink ? S.notHere : undefined });
  });

  let hiddenAt = 0;
  doc.addEventListener("visibilitychange", () => {
    if (doc.hidden) hiddenAt = Date.now();
    else if (active && hiddenAt && Date.now() - hiddenAt > 60_000) void page.load();
  });

  // ── Layers ───────────────────────────────────────────────────────────────────────────────

  function PickLayer() {
    const overlay = useRef<HTMLDivElement>(null);
    const outline = useRef<HTMLDivElement>(null);
    const chip = useRef<HTMLSpanElement>(null);
    useLayoutEffect(() => {
      if (!overlay.current || !outline.current || !chip.current) return;
      const mode = startPick(
        win,
        deps.host,
        { overlay: overlay.current, outline: outline.current, chip: chip.current },
        {
          onPick: (p) => compose(p),
          onWholePage: () => compose(null),
          onCancel: () => cancelPick(),
        },
      );
      return () => mode.stop();
    }, []);
    return h(PickOverlay, { overlay, outline, chip });
  }

  function Layers() {
    const l = useStore(store, (s) => s.ui.layer);
    const panelOpen = useStore(store, (s) => s.ui.panelOpen);
    const threadId = useStore(store, (s) => s.thread.id);
    const composing = useStore(store, (s) => s.composer !== null);
    const status = useStore(store, (s) => s.session.status);
    const allowed = status === "signedIn" || status === "publicAnon" || status === "ended";
    useEffect(() => tracker.schedule(), [l, threadId]);
    if (!allowed) return null;
    return h(
      PartContext.Provider,
      { value },
      l === "pick" ? h(PickLayer, null) : null,
      panelOpen && status === "signedIn" ? h(Panel, null) : null,
      threadId && status === "signedIn" ? h(Thread, { key: threadId }) : null,
      composing ? h(Composer, null) : null,
      status === "signedIn" || status === "publicAnon" ? h(PinLayer, null) : null,
    );
  }

  function Dock() {
    return h(PartContext.Provider, { value }, h(HintBar, null));
  }

  return {
    comment: startPicking,
    openPage: () => openPanel("page"),
    openInbox: () => openPanel("inbox"),
    openCount: () => (store.get().page.loaded ? openCount(store.get()) : null),
    unreadCount: () => store.get().inbox.counts?.total ?? null,
    layers: () => h(Layers, null),
    dock: () => (store.get().ui.layer === "pick" ? h(Dock, null) : null),
    hotkey: () => {
      if (layer() !== "pick") return false;
      cancelPick();
      return true;
    },
    // Layers close themselves on Escape; this is for focus left on the toolbar (§10.6).
    escape: () => {
      const s = store.get();
      if (s.ui.layer === "pick") cancelPick();
      else if (s.composer) closeComposer();
      else if (s.thread.id) closeThread();
      else if (s.ui.panelOpen) closePanel();
      else return false;
      return true;
    },
    onSession: sync,
    thread: (id) => {
      if (active && store.get().page.loaded) openThread(id, { missing: S.notHere });
      else linked = id;
    },
    onHide: () => {
      cancelPick(false);
      closeComposer(false);
      store.set((s) => ({
        thread: emptyThread(),
        ui: { ...s.ui, panelOpen: false, layer: "none" },
      }));
      sync();
    },
  };
}
