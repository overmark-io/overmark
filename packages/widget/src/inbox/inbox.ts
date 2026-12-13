import type { Comment, InboxCounts, InboxList } from "@overmark/shared";
import type { PartDeps } from "../app/deps";
import { emptyInbox, setInbox } from "../app/state";
import { readJson } from "../core/storage";
import { jumpTarget, pageKey } from "../core/url";

// The inbox (widget design §8): the three lists, the unread counts and their refresh schedule,
// and jumping to a thread on this page or another.

export const BACKGROUND_MS = 120_000;
const VISIBLE_STALE_MS = 60_000;
const AFTER_WRITE_MS = 2_000;
const ACTIVE_WINDOW_MS = 10 * 60_000;
const JUMP_TTL_MS = 60_000;

export interface Inbox {
  /** Fetch the counts now (boot, opening the tab). */
  refreshCounts(): Promise<void>;
  /** Debounced refresh 2 s after the person's own write or mark-read. */
  soon(): void;
  loadList(list: InboxList, more?: boolean): Promise<void>;
  setUnreadOnly(on: boolean): void;
  /** Called when `total` changed (reload the page's threads once, refetch an open thread). */
  onTotalChange(fn: () => void): void;
  /** Where a comment opens from a list: this page, or a URL to go to (null: no link). */
  targetOf(c: Comment): { here: true } | { here: false; href: string | null };
  /** Store the thread to open after a jump, then go there. */
  jump(c: Comment, href: string): void;
  /** The thread id to open after a jump that brought us here, once. */
  takeJump(): string | null;
  start(): void;
  stop(): void;
  reset(): void;
}

export function createInbox(deps: PartDeps): Inbox {
  const { store, api, win, tab } = deps;
  const doc = win.document;
  let lastInput = deps.now();
  let otherTabAt = 0;
  let soonTimer: number | undefined;
  let bgTimer: number | undefined;
  let inflight: Promise<void> | null = null;
  let running = false;
  const totalListeners: (() => void)[] = [];
  const cleanups: (() => void)[] = [];

  const signedIn = () => store.get().session.status === "signedIn";

  // Counts another tab of this project just fetched: shown here, and this tab skips its own
  // background request for a while (§8.4).
  deps.onBroadcast((m) => {
    const msg = m as { type?: string; counts?: InboxCounts } | null;
    if (!running || msg?.type !== "counts" || !msg.counts || typeof msg.counts.total !== "number")
      return;
    otherTabAt = deps.now();
    apply(msg.counts, store.get().inbox.countsAt);
  });

  const apply = (counts: InboxCounts, at: number) => {
    const prev = store.get().inbox.counts;
    setInbox(store, { counts, countsAt: at });
    if (prev && prev.total !== counts.total) for (const fn of totalListeners) fn();
  };

  async function refreshCounts() {
    if (!signedIn()) return;
    inflight ??= (async () => {
      try {
        const counts = await api.request<InboxCounts>("GET", "/inbox/counts");
        apply(counts, deps.now());
        deps.broadcast({ type: "counts", counts });
      } catch (error) {
        // No retry loop: the next attempt is the next scheduled one (§8.4).
        deps.fail(error, "read");
      } finally {
        inflight = null;
      }
    })();
    await inflight;
  }

  /** The background tick: every 120 s, visible tab, session, recent input, no fresher counts. */
  function scheduleBackground() {
    win.clearTimeout(bgTimer);
    if (!running) return;
    bgTimer = win.setTimeout(() => {
      const now = deps.now();
      const fresh = now - Math.max(store.get().inbox.countsAt, otherTabAt) < BACKGROUND_MS;
      if (!doc.hidden && signedIn() && now - lastInput < ACTIVE_WINDOW_MS && !fresh)
        void refreshCounts();
      scheduleBackground();
    }, BACKGROUND_MS);
  }

  async function loadList(list: InboxList, more = false) {
    if (!signedIn()) return;
    const current = store.get().inbox.lists[list];
    if (current.loading) return;
    const unreadOnly = store.get().inbox.unreadOnly;
    const set = (patch: Partial<typeof current>) =>
      setInbox(store, {
        lists: {
          ...store.get().inbox.lists,
          [list]: { ...store.get().inbox.lists[list], ...patch },
        },
      });
    set({ loading: true, error: null });
    try {
      const res = await api.request<{ items: Comment[]; nextCursor: string | null }>(
        "GET",
        "/inbox",
        {
          query: {
            list,
            limit: 30,
            unread: unreadOnly ? "true" : undefined,
            cursor: more ? (current.nextCursor ?? undefined) : undefined,
          },
        },
      );
      if (store.get().inbox.unreadOnly !== unreadOnly) {
        set({ loading: false });
        return;
      }
      const items = more
        ? [...current.items, ...res.items.filter((c) => !current.items.some((o) => o.id === c.id))]
        : res.items;
      set({ items, nextCursor: res.nextCursor, loaded: true, loading: false });
    } catch (error) {
      set({ loading: false, error: deps.fail(error, "read").text });
    }
  }

  const onInput = () => {
    lastInput = deps.now();
  };
  let hiddenAt = 0;
  const onVisibility = () => {
    if (doc.hidden) {
      hiddenAt = deps.now();
      return;
    }
    if (hiddenAt && deps.now() - store.get().inbox.countsAt > VISIBLE_STALE_MS)
      void refreshCounts();
  };

  return {
    refreshCounts,
    soon() {
      win.clearTimeout(soonTimer);
      soonTimer = win.setTimeout(() => void refreshCounts(), AFTER_WRITE_MS);
    },
    loadList,
    setUnreadOnly(on) {
      setInbox(store, { unreadOnly: on });
      void loadList(store.get().ui.inboxList);
    },
    onTotalChange(fn) {
      totalListeners.push(fn);
    },
    targetOf(c) {
      const here = pageKey(win.location.href);
      if (c.exactPage !== undefined && store.get().page.threads.has(c.id)) return { here: true };
      const key = pageKey(c.url);
      if (key !== null && key === here) return { here: true };
      return { here: false, href: jumpTarget(c.url, win.location.origin) };
    },
    jump(c, href) {
      tab.set("j", JSON.stringify({ id: c.id, at: deps.now() }));
      win.location.assign(href);
    },
    takeJump() {
      const j = readJson<{ id?: unknown; at?: unknown }>(tab, "j");
      tab.remove("j");
      if (!j || typeof j.id !== "string" || typeof j.at !== "number") return null;
      return deps.now() - j.at <= JUMP_TTL_MS ? j.id : null;
    },
    start() {
      if (running) return;
      running = true;
      const opts = { capture: true, passive: true } as const;
      win.addEventListener("pointerdown", onInput, opts);
      win.addEventListener("keydown", onInput, opts);
      doc.addEventListener("visibilitychange", onVisibility);
      cleanups.push(() => {
        win.removeEventListener("pointerdown", onInput, opts);
        win.removeEventListener("keydown", onInput, opts);
        doc.removeEventListener("visibilitychange", onVisibility);
      });
      scheduleBackground();
    },
    stop() {
      running = false;
      win.clearTimeout(bgTimer);
      win.clearTimeout(soonTimer);
      for (const fn of cleanups.splice(0)) fn();
    },
    reset() {
      setInbox(store, emptyInbox());
    },
  };
}
