import type { Comment } from "@overmark/shared";
import { vi } from "vitest";
import { isFailure, messageFor } from "../api/errors";
import type { PartDeps } from "../app/deps";
import { type AppState, initialState } from "../app/state";
import { createStore } from "../core/store";
import type { SessionController } from "../session/session";
import { fakeApi, type Handler, memoryStore, widgetSession } from "./fakes";

// Part B controllers with a fake API and a fake window (no layout).

export function comment(over: Partial<Comment> = {}): Comment {
  return {
    id: "c1",
    projectId: "proj1",
    author: { type: "user", id: "u1", name: "Anna" },
    body: "Hello",
    mentions: [],
    status: "open",
    assignee: null,
    resolvedAt: null,
    resolvedBy: null,
    url: "https://shop.test/pricing",
    urlOrigin: "https://shop.test",
    urlPath: "/pricing",
    pageTitle: "Pricing",
    anchor: null,
    viewport: null,
    replyCount: 0,
    lastActivityAt: "2026-11-16T10:00:00.000000Z",
    createdAt: "2026-11-16T10:00:00.000000Z",
    editedAt: null,
    editedBy: null,
    unread: false,
    following: true,
    canManage: true,
    screenshot: null,
    exactPage: true,
    ...over,
  };
}

export function partDeps(routes: Record<string, Handler>, href = "https://shop.test/pricing") {
  const store = createStore<AppState>(initialState());
  store.set((s) => ({
    session: { ...s.session, status: "signedIn", ...widgetSession() },
  }));
  const { api, calls } = fakeApi(routes);
  const session = { onFailure: vi.fn() } as unknown as SessionController;
  const announce = vi.fn();
  const toast = vi.fn();
  const broadcast = vi.fn();
  const listeners: ((m: unknown) => void)[] = [];
  let now = 1_800_000_000_000;
  const loc = new URL(href);
  const win = Object.assign(Object.create(null), {
    location: {
      href,
      origin: loc.origin,
      pathname: loc.pathname,
      assign: vi.fn(),
    },
    document: { hidden: false, addEventListener: vi.fn(), removeEventListener: vi.fn() },
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms),
    clearTimeout: (t: number) => clearTimeout(t),
  });
  const deps: PartDeps = {
    base: "https://feedback.test",
    pk: "pk_0123456789abcdefABCD",
    store,
    api,
    session,
    win: win as Window & typeof globalThis,
    host: {} as HTMLElement,
    root: {} as ShadowRoot,
    container: {} as HTMLElement,
    local: memoryStore(),
    tab: memoryStore(),
    toast,
    announce,
    broadcast,
    onBroadcast: (fn) => listeners.push(fn),
    focusToolbar: vi.fn(),
    now: () => now,
    fail(error, during, context) {
      if (!isFailure(error)) throw error;
      session.onFailure(error, during);
      return Object.assign(error, { text: messageFor(error, context) });
    },
  };
  return {
    deps,
    store,
    calls,
    session,
    announce,
    toast,
    broadcast,
    receive: (m: unknown) => {
      for (const fn of listeners) fn(m);
    },
    advance: (ms: number) => {
      now += ms;
    },
  };
}
