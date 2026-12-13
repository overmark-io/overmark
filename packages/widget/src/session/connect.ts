import type { WidgetSession } from "@overmark/shared";
import type { ApiClient } from "../api/client";
import { isFailure } from "../api/errors";
import { type AppStore, setSession } from "../app/state";
import * as S from "../core/strings";
import type { SessionController } from "./session";

// Account sign-in (widget design §4.6): a popup on the instance hands a one-time code to this
// page by `postMessage`; the widget accepts it only from the instance's origin, from that popup,
// with its own `state`, and redeems it for a widget token.

export interface ConnectDeps {
  store: AppStore;
  api: ApiClient;
  session: SessionController;
  base: string;
  pk: string;
  win: Pick<Window, "open" | "location"> & {
    crypto: Crypto;
    addEventListener(type: "message", fn: (event: MessageEvent) => void): void;
    removeEventListener(type: "message", fn: (event: MessageEvent) => void): void;
  };
  setInterval: typeof setInterval;
  clearInterval: typeof clearInterval;
  setTimeout: typeof setTimeout;
  clearTimeout: typeof clearTimeout;
}

const LISTEN_MS = 5 * 60_000;

/** 16 random bytes, base64url. */
export function newState(crypto: Crypto): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function connectUrl(base: string, pk: string, origin: string, state: string): string {
  const q = new URLSearchParams({ project: pk, origin, state });
  return `${base}/widget/connect?${q.toString()}`;
}

export interface Connector {
  /** Must run inside the click handler (a user gesture), or the popup is blocked. */
  start(): void;
  cancel(): void;
}

export function createConnector(deps: ConnectDeps): Connector {
  const instanceOrigin = new URL(deps.base).origin;
  let stop: (() => void) | null = null;

  const fail = (error: string | null) =>
    setSession(deps.store, { connect: { state: "idle", error } });

  return {
    start() {
      stop?.();
      const state = newState(deps.win.crypto);
      const url = connectUrl(deps.base, deps.pk, deps.win.location.origin, state);
      const popup = deps.win.open(url, "overmark-connect", "popup,width=480,height=640");
      if (!popup) {
        fail(S.popupBlocked);
        return;
      }
      setSession(deps.store, { connect: { state: "waiting", error: null } });
      let done = false;
      const onMessage = (event: MessageEvent) => void receive(event);
      const receive = async (event: MessageEvent) => {
        if (done || event.origin !== instanceOrigin || event.source !== popup) return;
        const data = event.data as { overmark?: unknown; code?: unknown; state?: unknown } | null;
        if (data?.overmark !== "connect" || data.state !== state) return;
        if (typeof data.code !== "string" || data.code.length < 20 || data.code.length > 200)
          return;
        done = true;
        cleanup();
        setSession(deps.store, { connect: { state: "redeeming", error: null } });
        try {
          const created = await deps.api.request<WidgetSession>("POST", "/session", {
            body: { connectCode: data.code },
            anonymous: true,
          });
          deps.session.adopt(created, "user");
        } catch (error) {
          fail(
            isFailure(error) && error.code === "network" ? S.errors.unreachable : S.signInFailed,
          );
        }
      };
      // Closed without a message: the person closed it, or a page with
      // `Cross-Origin-Opener-Policy: same-origin` cut it off (its handle then reads `closed`
      // while the window still says it can't reach the site). The page cannot tell the two
      // apart, so the card names the second case (§3.4).
      const poll = deps.setInterval(() => {
        if (popup.closed && !done) {
          done = true;
          cleanup();
          fail(S.popupClosed);
        }
      }, 500);
      const timeout = deps.setTimeout(() => {
        if (!done) {
          done = true;
          cleanup();
          fail(null);
        }
      }, LISTEN_MS);
      const cleanup = () => {
        deps.win.removeEventListener("message", onMessage);
        deps.clearInterval(poll);
        deps.clearTimeout(timeout);
        stop = null;
      };
      deps.win.addEventListener("message", onMessage);
      stop = () => {
        done = true;
        cleanup();
      };
    },
    cancel() {
      stop?.();
      fail(null);
    },
  };
}
