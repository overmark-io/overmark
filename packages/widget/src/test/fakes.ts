import type { WidgetConfig, WidgetSession } from "@overmark/shared";
import type { ApiClient, RequestOptions } from "../api/client";
import { ApiFailure } from "../api/errors";
import type { KeyStore } from "../core/storage";

// Test doubles for the session machine and the connector.

export function memoryStore(persistent = true): KeyStore & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    get: (n) => data.get(n) ?? null,
    set: (n, v) => void data.set(n, v),
    remove: (n) => void data.delete(n),
    persistent,
  };
}

export type Handler = (body: unknown, options: RequestOptions, token: string | null) => unknown;

/** A fake API: `routes["POST /session"]` returns a value or throws an ApiFailure. */
export function fakeApi(routes: Record<string, Handler>) {
  let token: string | null = null;
  const calls: { route: string; body: unknown; token: string | null }[] = [];
  const api: ApiClient = {
    async request<T>(method: string, path: string, options: RequestOptions = {}) {
      const route = `${method} ${path}`;
      const sent = options.anonymous ? null : token;
      calls.push({ route, body: options.body, token: sent });
      const handler = routes[route];
      if (!handler) throw new ApiFailure(404, "not_found", `no route ${route}`);
      return handler(options.body, options, sent) as T;
    },
    async lookupInvite<T>(t: string) {
      calls.push({ route: "LOOKUP", body: t, token: null });
      const handler = routes.LOOKUP;
      if (!handler) throw new ApiFailure(404, "invite_not_found", "no");
      return handler(t, {}, null) as T;
    },
    setToken(next) {
      token = next;
    },
  };
  return { api, calls, token: () => token };
}

export const fail = (
  status: number,
  code: string,
  details: Record<string, unknown> | null = null,
) => {
  throw new ApiFailure(status, code, code, details, (details?.retryAfter as number) ?? null);
};

export function config(over: Partial<WidgetConfig["settings"]> = {}): WidgetConfig {
  return {
    project: { id: "proj1", name: "Shop" },
    settings: {
      triggers: {
        hotkey: { enabled: true, combo: "Alt+Shift+O" },
        inviteLink: true,
        storedSession: true,
        element: true,
        floatingButton: false,
        jsApi: true,
      },
      access: { whoCanComment: "invited" },
      captcha: { required: false, provider: null, siteKey: null },
      capture: { screenshots: true, console: true, maskInputs: true },
      ...over,
    },
    branding: { brandName: "Overmark", color: "#2563EB", logoUrl: null },
  };
}

export function widgetSession(over: Partial<WidgetSession> = {}): WidgetSession {
  return {
    actor: { type: "guest", id: "g1", name: "Gus", role: "reporter" },
    token: null,
    project: { id: "proj1", name: "Shop" },
    can: { comment: true, moderate: false, seeAll: true, mention: true },
    expiresAt: null,
    ...over,
  };
}
