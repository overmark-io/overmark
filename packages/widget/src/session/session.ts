import type { WidgetConfig, WidgetSession } from "@overmark/shared";
import type { ApiClient } from "../api/client";
import { type ApiFailure, isFailure } from "../api/errors";
import {
  type AppStore,
  type PendingInvite,
  type SessionSlice,
  setSession,
  type TriggerSettings,
} from "../app/state";
import { type KeyStore, readJson } from "../core/storage";
import * as S from "../core/strings";
import { cleanSingleLine } from "../core/text";
import { lookupInvite } from "./invite";

// Sessions (widget design §4): the stored record, the boot sequence, guests by invite, sign-out,
// and what a 401 or 403 does mid-session. Account sign-in is `connect.ts`.

export const GUEST_WINDOW_MS = 90 * 864e5;
const DAY_MS = 864e5;

/** `localStorage["overmark:<pk>:s"]` (§4.5). */
export interface SessionRecord {
  v: 1;
  k: "guest" | "user";
  t: string;
  n: string;
  exp: number | null;
  at: number;
}

export function readRecord(local: KeyStore, now: number): SessionRecord | null {
  const r = readJson<SessionRecord>(local, "s");
  const valid =
    r !== null &&
    typeof r === "object" &&
    r.v === 1 &&
    (r.k === "guest" || r.k === "user") &&
    typeof r.t === "string" &&
    /^om[gw]_[A-Za-z0-9_-]{20,200}$/.test(r.t) &&
    typeof r.n === "string" &&
    typeof r.at === "number" &&
    (r.exp === null || typeof r.exp === "number");
  if (!valid) {
    if (local.get("s") !== null) local.remove("s");
    return null;
  }
  const exp = r.exp ?? (r.k === "guest" ? r.at + GUEST_WINDOW_MS : null);
  if (exp !== null && exp <= now) {
    local.remove("s");
    return null;
  }
  return r;
}

export function guestRecord(token: string, name: string, now: number): SessionRecord {
  return { v: 1, k: "guest", t: token, n: name, exp: now + GUEST_WINDOW_MS, at: now };
}

export function userRecord(token: string, name: string, expiresAt: string | null, now: number) {
  const exp = expiresAt ? Date.parse(expiresAt) : null;
  return {
    v: 1,
    k: "user",
    t: token,
    n: name,
    exp: exp !== null && Number.isFinite(exp) ? exp : null,
    at: now,
  } satisfies SessionRecord;
}

/**
 * The rolling guest window: after a successful identify, `at` moves forward at most once a day
 * and `exp` with it. Null when nothing changes.
 */
export function rolled(record: SessionRecord, now: number): SessionRecord | null {
  if (record.k !== "guest" || now - record.at < DAY_MS) return null;
  return { ...record, at: now, exp: now + GUEST_WINDOW_MS };
}

export const DEFAULT_TRIGGERS: TriggerSettings = {
  hotkey: { enabled: true, combo: "Alt+Shift+O" },
  inviteLink: true,
  storedSession: true,
  element: true,
  floatingButton: false,
  jsApi: true,
};

/** `config.settings.triggers` read defensively: unknown values fall back to the defaults. */
export function parseTriggers(raw: unknown): TriggerSettings {
  const t = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const bool = (v: unknown, d: boolean) => (typeof v === "boolean" ? v : d);
  const hk = (t.hotkey && typeof t.hotkey === "object" ? t.hotkey : {}) as Record<string, unknown>;
  return {
    hotkey: {
      enabled: bool(hk.enabled, true),
      combo:
        typeof hk.combo === "string" &&
        /^(?:(?:Ctrl|Alt|Shift|Meta)\+){1,3}[A-Z0-9]$/.test(hk.combo)
          ? hk.combo
          : DEFAULT_TRIGGERS.hotkey.combo,
    },
    inviteLink: bool(t.inviteLink, true),
    storedSession: bool(t.storedSession, true),
    element: bool(t.element, true),
    floatingButton: bool(t.floatingButton, false),
    jsApi: bool(t.jsApi, true),
  };
}

/** The loader's cache of the trigger settings (§2.3). */
export function triggerCache(t: TriggerSettings, now: number): string {
  return JSON.stringify({
    t: now,
    h: t.hotkey.enabled ? t.hotkey.combo : 0,
    b: t.floatingButton ? 1 : 0,
    e: t.element ? 1 : 0,
    s: t.storedSession ? 1 : 0,
  });
}

export interface SessionDeps {
  store: AppStore;
  api: ApiClient;
  /** localStorage keys of this project. */
  local: KeyStore;
  /** sessionStorage keys of this project. */
  tab: KeyStore;
  /** `location.origin` of the host page. */
  origin: string;
  now: () => number;
  /** True when the instance answers at all (its `w.js` is CORS-open). */
  probe: () => Promise<boolean>;
  /** Tell other tabs to re-read the stored session. */
  broadcast: () => void;
  warn: (message: string) => void;
  toast: (text: string) => void;
}

export type BootReason = "explicit" | "session" | "idle";

export interface SessionController {
  boot(reason: BootReason): Promise<void>;
  /** Guest by invite (§4.3): null on success, else the message to show. */
  join(name: string): Promise<string | null>;
  /** Stores a session the server just created (guest join, account sign-in, public guest). */
  adopt(session: WidgetSession, kind: "guest" | "user"): void;
  signOut(): Promise<void>;
  /** Re-identify (refresh `can`); a 401 or 403 ends the session. */
  refresh(): Promise<void>;
  /** Another tab changed the stored session. */
  reread(): Promise<void>;
  /** For every API call (part B too): what a failure means for the session (§4.7). */
  onFailure(failure: ApiFailure, during: "identify" | "write" | "read"): void;
}

export function createSession(deps: SessionDeps): SessionController {
  const { store, api, local, tab } = deps;
  const session = () => store.get().session;
  let record: SessionRecord | null = null;

  const setRecord = (next: SessionRecord | null) => {
    record = next;
    api.setToken(next?.t ?? null);
    if (next) local.set("s", JSON.stringify(next));
    else local.remove("s");
  };

  const anonymousStatus = (config: WidgetConfig | null): SessionSlice["status"] =>
    config?.settings.access.whoCanComment === "anyone" ? "publicAnon" : "askInvite";

  const signedIn = (s: WidgetSession, kind: "guest" | "user") =>
    setSession(store, {
      status: "signedIn",
      actor: s.actor,
      can: s.can,
      project: s.project,
      expiresAt: s.expiresAt ?? null,
      kind,
      invite: null,
      deadInvite: false,
      connect: { state: "idle", error: null },
    });

  const signedOut = (status: SessionSlice["status"]) =>
    setSession(store, {
      status,
      actor: null,
      can: null,
      expiresAt: null,
      kind: null,
      connect: { state: "idle", error: null },
    });

  async function identify(): Promise<WidgetSession | ApiFailure> {
    try {
      return await api.request<WidgetSession>("POST", "/session", { body: {} });
    } catch (error) {
      if (isFailure(error)) return error;
      throw error;
    }
  }

  /** 401, or 403 `forbidden` on identify: the stored session is no good any more. */
  const lostSession = (f: ApiFailure) =>
    f.status === 401 || (f.status === 403 && f.code === "forbidden");

  async function unavailable(): Promise<void> {
    if (deps.origin === "null") {
      setSession(store, { status: "unavailable", unavailable: { reason: "frame" } });
      return;
    }
    const reachable = await deps.probe().catch(() => false);
    if (reachable) {
      // A refused Origin and an unknown key both answer without CORS headers, so the browser
      // cannot tell them apart; the card names the origin, the console names both causes.
      deps.warn(
        `Overmark: the instance refused ${deps.origin}. Check that data-project is the project’s public key and that this origin is in its allowed domains.`,
      );
      setSession(store, {
        status: "unavailable",
        unavailable: { reason: "origin", origin: deps.origin },
      });
    } else {
      setSession(store, { status: "unavailable", unavailable: { reason: "network" } });
    }
  }

  async function pendingInvite(config: WidgetConfig, triggers: TriggerSettings): Promise<void> {
    const token = tab.get("i");
    if (!token) return;
    if (!triggers.inviteLink) {
      tab.remove("i");
      return;
    }
    if (session().status === "signedIn") {
      tab.remove("i");
      const name = session().actor?.name;
      if (name) deps.toast(S.alreadySignedIn(name));
      return;
    }
    const found = await lookupInvite(api, token, config.project.id);
    if (found.ok) {
      const invite: PendingInvite = found.invite;
      setSession(store, {
        status: invite.guestAllowed ? "needName" : "inviteNeedsAccount",
        invite,
        deadInvite: false,
      });
      return;
    }
    if (found.reason === "network") return;
    tab.remove("i");
    setSession(store, { deadInvite: true });
  }

  const controller: SessionController = {
    async boot(reason) {
      if (deps.origin === "null") {
        await unavailable();
        return;
      }
      setSession(store, { status: "loading", memoryOnly: !local.persistent });
      record = readRecord(local, deps.now());
      api.setToken(record?.t ?? null);
      const [configResult, identity] = await Promise.all([
        api.request<WidgetConfig>("GET", "/config").catch((e: unknown) => e as ApiFailure),
        record ? identify() : Promise.resolve(null),
      ]);
      if (isFailure(configResult)) {
        if (configResult.code === "network") await unavailable();
        else setSession(store, { status: "unavailable", unavailable: { reason: "network" } });
        return;
      }
      const config = configResult;
      const triggers = parseTriggers(config.settings.triggers);
      local.set("c", triggerCache(triggers, deps.now()));
      setSession(store, { config, triggers, project: config.project, unavailable: null });

      if (identity && !isFailure(identity) && record) {
        const next = rolled(record, deps.now());
        if (next) setRecord(next);
        signedIn(identity, record.k);
      } else if (identity && isFailure(identity)) {
        if (lostSession(identity)) {
          setRecord(null);
          deps.broadcast();
          if (reason === "session" && !tab.get("i")) {
            signedOut("ended");
            return;
          }
        } else {
          setSession(store, { status: "unavailable", unavailable: { reason: "network" } });
          return;
        }
      }
      if (session().status !== "signedIn") signedOut(anonymousStatus(config));
      await pendingInvite(config, triggers);
    },

    async join(rawName) {
      const invite = session().invite;
      if (!invite) return S.deadInvite;
      const name = cleanSingleLine(rawName, 80);
      if (name === null) return S.enterName;
      try {
        const created = await api.request<WidgetSession>("POST", "/session", {
          body: { inviteToken: invite.token, name },
          anonymous: true,
        });
        tab.remove("i");
        controller.adopt(created, "guest");
        return null;
      } catch (error) {
        if (!isFailure(error)) throw error;
        if (error.code === "invite_not_found" || error.code === "invite_unavailable") {
          tab.remove("i");
          setSession(store, {
            invite: null,
            deadInvite: true,
            status: anonymousStatus(session().config),
          });
          return null;
        }
        if (error.code === "rate_limited") {
          return S.tooManyAttempts(Math.max(1, Math.ceil((error.retryAfter ?? 60) / 60)));
        }
        if (error.code === "validation") return S.enterName;
        return S.errors.unreachable;
      }
    },

    adopt(created, kind) {
      if (!created.token) return;
      const now = deps.now();
      setRecord(
        kind === "guest"
          ? guestRecord(created.token, created.actor.name, now)
          : userRecord(created.token, created.actor.name, created.expiresAt ?? null, now),
      );
      deps.broadcast();
      signedIn(created, kind);
    },

    async signOut() {
      const kind = record?.k ?? session().kind;
      if (kind === "user") {
        await api.request("DELETE", "/session").catch(() => undefined);
      }
      setRecord(null);
      deps.broadcast();
      signedOut(anonymousStatus(session().config));
      deps.toast(S.signedOut);
    },

    async refresh() {
      if (!record) return;
      const identity = await identify();
      if (!isFailure(identity)) {
        signedIn(identity, record.k);
        return;
      }
      controller.onFailure(identity, "identify");
    },

    async reread() {
      const next = readRecord(local, deps.now());
      if (next?.t === record?.t) return;
      record = next;
      api.setToken(next?.t ?? null);
      if (!next) {
        // Signed out in another tab. A composer open here keeps its text, as when access ends
        // (§4.1 `ended`, deviation C9); otherwise this tab is simply signed out too.
        if (session().status === "signedIn")
          signedOut(store.get().composer ? "ended" : anonymousStatus(session().config));
        return;
      }
      const identity = await identify();
      if (!isFailure(identity)) signedIn(identity, next.k);
      else controller.onFailure(identity, "identify");
    },

    onFailure(failure, during) {
      if (failure.status === 401 || (during === "identify" && lostSession(failure))) {
        if (!record && session().status !== "signedIn") return;
        setRecord(null);
        deps.broadcast();
        signedOut("ended");
        return;
      }
      if (failure.status === 403 && failure.code === "forbidden" && during === "write") {
        void controller.refresh();
      }
    },
  };
  return controller;
}
