import type { Comment, CommentDetail, CreateCommentBody } from "@overmark/shared";
import { resolveAnchor } from "../anchor/resolve";
import type { PartDeps } from "../app/deps";
import {
  type AnchorState,
  type AppState,
  type AppStore,
  emptyPage,
  type LocalComment,
  setPage,
} from "../app/state";
import { loadCapture } from "../capture/load";
import type { Shot } from "../capture/types";
import * as S from "../core/strings";
import { pageKey, pageUrl } from "../core/url";
import type { Tracker } from "../pins/tracker";

// A page's threads (widget design §6.1, §6.2): loading, numbering, grouping, and keeping each
// anchor attached to its element as the page changes. New comments are sent from here (§7.3).

export const PAGE_LIMIT = 300;

/** Thread ids by creation, oldest first: pin number = index + 1 (§6.1). */
export function orderOf(threads: Map<string, Comment>): string[] {
  return [...threads.values()]
    .sort((a, b) =>
      a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : a.id < b.id ? -1 : 1,
    )
    .map((c) => c.id);
}

export type Group = "onPage" | "hidden" | "detached" | "page" | "other";

export const groupOf = (c: Comment, anchor: AnchorState | undefined): Group =>
  c.exactPage === false
    ? "other"
    : !c.anchor
      ? "page"
      : anchor === "detached" || anchor === "hidden"
        ? anchor
        : "onPage";

/** The threads the lists show, by group, in pin-number order. Resolved only when asked for. */
export function groups(s: Pick<AppState, "page" | "anchors" | "ui">) {
  const out = { onPage: [], hidden: [], detached: [], page: [], other: [] } as Record<
    Group,
    Comment[]
  >;
  for (const id of s.page.order) {
    const c = s.page.threads.get(id);
    if (!c || (c.status === "resolved" && !s.ui.showResolved)) continue;
    out[groupOf(c, s.anchors.get(id))].push(c);
  }
  return out;
}

/** Open and in-progress threads in the loaded set, for the toolbar's count. */
export const openCount = (s: AppState) =>
  [...s.page.threads.values()].filter((c) => c.status !== "resolved").length;

const LISTS = ["mine", "following", "mentions"] as const;

/** Each inbox list with `fn` applied to its items. */
const mapLists = (s: AppState, fn: (items: Comment[]) => Comment[]) => {
  const lists = { ...s.inbox.lists };
  for (const k of LISTS) lists[k] = { ...lists[k], items: fn(lists[k].items) };
  return { ...s.inbox, lists };
};

/** Replace a thread wherever it is shown: page set, inbox lists, open thread. */
export function patchComment(store: AppStore, id: string, fn: (c: Comment) => Comment): void {
  store.set((s) => {
    const next: Partial<AppState> = {};
    const p = s.page.threads.get(id);
    if (p) {
      const threads = new Map(s.page.threads);
      threads.set(id, fn(p));
      next.page = { ...s.page, threads };
    }
    next.inbox = mapLists(s, (items) => items.map((c) => (c.id === id ? fn(c) : c)));
    if (s.thread.id === id && s.thread.comment) {
      next.thread = { ...s.thread, comment: fn(s.thread.comment) as Comment | CommentDetail };
    }
    return next;
  });
}

/** Put a fresh copy from the server everywhere it is shown (keeps `exactPage`). */
export function upsertComment(store: AppStore, c: Comment): void {
  patchComment(store, c.id, (old) => ({ ...c, exactPage: old.exactPage ?? c.exactPage }));
}

export function removeComment(store: AppStore, id: string): void {
  store.set((s) => {
    const threads = new Map(s.page.threads);
    threads.delete(id);
    const anchors = new Map(s.anchors);
    anchors.delete(id);
    return {
      page: { ...s.page, threads, order: orderOf(threads) },
      inbox: mapLists(s, (items) => items.filter((c) => c.id !== id)),
      anchors,
    };
  });
}

export interface PageThreads {
  /** Load (or reload) this page's threads. */
  load(): Promise<void>;
  /** Drop everything (page change, signed out). */
  reset(): void;
  /**
   * Send a new comment: the pending pin and row appear at once (§7.3). Resolves true once the
   * server has it, false when it is kept as "Not sent" (or handed back because the session ended).
   */
  send(
    body: string,
    context: Omit<CreateCommentBody, "body">,
    el: Element | null,
    shot?: Shot,
  ): Promise<boolean>;
  /** Send a "Not sent" comment again; resolves as `send`. */
  retry(localId: string): Promise<boolean>;
  discard(localId: string): void;
  /** Called once the threads of a page are in (for the jump of §8.3). */
  onLoaded(fn: () => void): void;
  /** A new comment refused because the session ended (§4.1: its text is kept). */
  onEnded(fn: (local: LocalComment) => void): void;
  stop(): void;
}

export function createPageThreads(deps: PartDeps, tracker: Tracker): PageThreads {
  const { store, api, win } = deps;
  const doc = win.document;
  let generation = 0;
  let localSeq = 0;
  let observer: MutationObserver | null = null;
  let mutationTimer: number | undefined;
  const loadedListeners: (() => void)[] = [];
  let ended: ((local: LocalComment) => void) | null = null;
  const ric =
    (
      win as Window & { requestIdleCallback?: (cb: (d: IdleDeadline) => void) => number }
    ).requestIdleCallback?.bind(win) ??
    ((cb: (d: IdleDeadline) => void) =>
      win.setTimeout(() => cb({ timeRemaining: () => 8, didTimeout: false }), 1));

  const setAnchors = (patch: [string, AnchorState][]) => {
    if (patch.length === 0) return;
    store.set((s) => {
      const anchors = new Map(s.anchors);
      let changed = false;
      for (const [id, st] of patch) {
        if (anchors.get(id) !== st) {
          anchors.set(id, st);
          changed = true;
        }
      }
      return changed ? { anchors } : {};
    });
  };

  // "attached" until the tracker's next pass says the element has no box (`onBox`, §6.1).
  /** Resolve the given threads' anchors in slices of at most 8 ms per idle callback. */
  function resolveSome(ids: string[], gen: number) {
    let i = 0;
    const work = (deadline: IdleDeadline) => {
      if (gen !== generation) return;
      const started = performance.now();
      const patch: [string, AnchorState][] = [];
      while (
        i < ids.length &&
        performance.now() - started < Math.min(8, Math.max(1, deadline.timeRemaining()))
      ) {
        const id = ids[i++] as string;
        const c = store.get().page.threads.get(id);
        if (!c) continue;
        if (!c.anchor || c.exactPage === false) {
          patch.push([id, "none"]);
          continue;
        }
        const found = resolveAnchor(c.anchor, doc);
        if (!found || isOurs(found.el)) {
          tracker.detach(id);
          patch.push([id, "detached"]);
          continue;
        }
        tracker.attach(id, found.el, c.anchor.offsetX, c.anchor.offsetY);
        patch.push([id, "attached"]);
      }
      setAnchors(patch);
      if (i < ids.length) ric(work);
    };
    ric(work);
  }

  const isOurs = (el: Element) => el === deps.host || deps.host.contains(el);

  /** The mutation tick (§6.2): anchors whose element is gone (or never found) are retried. */
  function onMutations() {
    const s = store.get();
    const retry = s.page.order.filter(
      (id) => s.anchors.get(id) !== "none" && !tracker.element(id)?.isConnected,
    );
    if (retry.length) resolveSome(retry, generation);
    tracker.schedule();
  }

  function observe() {
    if (observer || typeof win.MutationObserver !== "function") return;
    const mo = new win.MutationObserver((records) => {
      // Our own host's changes (pins, popovers) are not the page's.
      if (records.every((r) => r.target === deps.host || isOurs(r.target as Element))) return;
      // Throttled, not debounced: a page that never stops changing still gets a tick at most
      // 250 ms after its first change (§6.2, deviation C6).
      mutationTimer ??= win.setTimeout(() => {
        mutationTimer = undefined;
        onMutations();
      }, 250);
    });
    mo.observe(doc.documentElement, { childList: true, subtree: true });
    observer = mo;
  }

  async function load() {
    const gen = ++generation;
    const key = pageKey(win.location.href);
    if (store.get().page.key !== key) {
      for (const id of store.get().page.order) tracker.detach(id);
      store.set({ page: { ...emptyPage(key), local: store.get().page.local }, anchors: new Map() });
    }
    setPage(store, { loading: true, error: null });
    const url = pageUrl(win.location);
    const all: Comment[] = [];
    let cursor: string | undefined;
    let truncated = false;
    try {
      do {
        const res = await api.request<{ items: Comment[]; nextCursor: string | null }>(
          "GET",
          "/comments",
          {
            query: { url, limit: 100, cursor },
          },
        );
        if (gen !== generation) return;
        all.push(...res.items);
        cursor = res.nextCursor ?? undefined;
        if (cursor && all.length >= PAGE_LIMIT) {
          truncated = true;
          break;
        }
      } while (cursor);
    } catch (error) {
      const f = deps.fail(error, "read");
      if (gen === generation) setPage(store, { loading: false, error: f.text });
      return;
    }
    const threads = new Map(all.slice(0, PAGE_LIMIT).map((c) => [c.id, c]));
    const before = store.get().page.threads;
    // Elements already attached stay attached; gone threads let go of theirs.
    for (const id of before.keys()) if (!threads.has(id)) tracker.detach(id);
    store.set((s) => {
      const anchors = new Map([...s.anchors].filter(([id]) => threads.has(id)));
      return {
        page: {
          ...s.page,
          key,
          threads,
          order: orderOf(threads),
          loaded: true,
          loading: false,
          truncated,
          error: null,
        },
        anchors,
      };
    });
    observe();
    const toResolve = [...threads.keys()].filter((id) => !tracker.has(id));
    resolveSome(toResolve, gen);
    for (const fn of loadedListeners) fn();
  }

  async function post(local: LocalComment): Promise<boolean> {
    const update = (patch: Partial<LocalComment>) =>
      setPage(store, {
        local: store.get().page.local.map((l) => (l.id === local.id ? { ...l, ...patch } : l)),
      });
    const create = (screenshot?: CreateCommentBody["screenshot"]) =>
      api.request<{ comment: CommentDetail }>("POST", "/comments", {
        body: { ...local.context, body: local.body, screenshot },
        noRetry: true,
      });
    try {
      // With a screenshot, the chunk (already loaded: it took it) uploads first (§7.1).
      const res = await (local.shot
        ? loadCapture(deps.base).then((m) => m.post(api, local, create))
        : create());
      const c: Comment = { ...res.comment, exactPage: true };
      tracker.detach(local.id);
      store.set((s) => {
        const threads = new Map(s.page.threads);
        threads.set(c.id, c);
        return {
          page: {
            ...s.page,
            threads,
            order: orderOf(threads),
            local: s.page.local.filter((l) => l.id !== local.id),
          },
        };
      });
      if (local.el?.isConnected && c.anchor) {
        tracker.attach(c.id, local.el, c.anchor.offsetX, c.anchor.offsetY);
        setAnchors([[c.id, "attached"]]);
      } else resolveSome([c.id], generation);
      if (local.lost) deps.toast(S.sentWithoutShot);
      else deps.announce(S.commentAdded);
      return true;
    } catch (error) {
      const f = deps.fail(error, "write");
      if (f.status === 401) {
        tracker.detach(local.id);
        setPage(store, { local: store.get().page.local.filter((l) => l.id !== local.id) });
        ended?.(local);
      } else {
        update({ state: "failed", error: f.text });
        deps.announce(S.notSentAnnounce(f.text));
      }
      return false;
    }
  }

  return {
    load,
    reset() {
      generation++;
      for (const id of store.get().page.order) tracker.detach(id);
      store.set({ page: emptyPage(pageKey(win.location.href)), anchors: new Map() });
    },
    send(body, context, el, shot) {
      const local: LocalComment = {
        id: `local-${++localSeq}`,
        body,
        context,
        state: "sending",
        error: null,
        el,
        shot,
      };
      setPage(store, { local: [...store.get().page.local, local] });
      if (el && context.anchor)
        tracker.attach(local.id, el, context.anchor.offsetX, context.anchor.offsetY);
      return post(local);
    },
    async retry(localId) {
      const local = store.get().page.local.find((l) => l.id === localId);
      if (!local || local.state === "sending") return false;
      const next = { ...local, state: "sending" as const, error: null };
      setPage(store, { local: store.get().page.local.map((l) => (l.id === localId ? next : l)) });
      return post(next);
    },
    discard(localId) {
      tracker.detach(localId);
      setPage(store, { local: store.get().page.local.filter((l) => l.id !== localId) });
    },
    onLoaded(fn) {
      loadedListeners.push(fn);
    },
    onEnded(fn) {
      ended = fn;
    },
    stop() {
      generation++;
      observer?.disconnect();
      observer = null;
      win.clearTimeout(mutationTimer);
      mutationTimer = undefined;
    },
  };
}
