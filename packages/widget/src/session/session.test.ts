import { describe, expect, it, vi } from "vitest";
import { type AppState, initialState } from "../app/state";
import { createStore } from "../core/store";
import * as S from "../core/strings";
import { config, fail, fakeApi, type Handler, memoryStore, widgetSession } from "../test/fakes";
import {
  createSession,
  GUEST_WINDOW_MS,
  parseTriggers,
  readRecord,
  rolled,
  type SessionRecord,
  triggerCache,
} from "./session";

// Widget design §11.2, session machine: every row of §4.1 and §4.7 with a fake API client;
// tokens and storage: the record round trip, expiry for both kinds, the rolling guest window.

const NOW = 1_800_000_000_000;
const GUEST_TOKEN = `omg_${"a".repeat(43)}`;
const WIDGET_TOKEN = `omw_${"b".repeat(43)}`;
const INVITE = `omi_${"c".repeat(43)}`;

function setup(
  routes: Record<string, Handler>,
  o: { origin?: string; reachable?: boolean; persistent?: boolean } = {},
) {
  const store = createStore<AppState>(initialState());
  const local = memoryStore(o.persistent ?? true);
  const tab = memoryStore();
  const { api, calls, token } = fakeApi(routes);
  const toasts: string[] = [];
  const warn = vi.fn();
  const broadcast = vi.fn();
  let now = NOW;
  const session = createSession({
    store,
    api,
    local,
    tab,
    origin: o.origin ?? "https://shop.test",
    now: () => now,
    probe: async () => o.reachable ?? true,
    broadcast,
    warn,
    toast: (t) => toasts.push(t),
  });
  return {
    store,
    local,
    tab,
    calls,
    token,
    toasts,
    warn,
    broadcast,
    session,
    s: () => store.get().session,
    setNow: (t: number) => {
      now = t;
    },
  };
}

const record = (over: Partial<SessionRecord> = {}): string =>
  JSON.stringify({
    v: 1,
    k: "guest",
    t: GUEST_TOKEN,
    n: "Gus",
    exp: NOW + 1000,
    at: NOW - 1000,
    ...over,
  });

const lookup =
  (guestAllowed: boolean, projectId = "proj1") =>
  () => ({
    invite: { project: { id: projectId, name: "Shop" }, invitedBy: { name: "Olivia" } },
    guestAllowed,
  });

describe("stored session record", () => {
  it("round trip; invalid records are removed", () => {
    const local = memoryStore();
    local.set("s", record());
    expect(readRecord(local, NOW)).toMatchObject({ k: "guest", t: GUEST_TOKEN });
    for (const bad of [
      "{",
      "null",
      JSON.stringify({ v: 2 }),
      record({ t: "nope" }),
      record({ k: "admin" as "guest" }),
    ]) {
      local.set("s", bad);
      expect(readRecord(local, NOW)).toBeNull();
      expect(local.get("s")).toBeNull();
    }
  });

  it("expiry: a past exp is deleted, for both kinds; a guest without exp gets 90 days from at", () => {
    const local = memoryStore();
    local.set("s", record({ exp: NOW - 1 }));
    expect(readRecord(local, NOW)).toBeNull();
    local.set("s", record({ k: "user", t: WIDGET_TOKEN, exp: NOW - 1 }));
    expect(readRecord(local, NOW)).toBeNull();
    local.set("s", record({ exp: null, at: NOW - GUEST_WINDOW_MS - 1 }));
    expect(readRecord(local, NOW)).toBeNull();
    local.set("s", record({ exp: null, at: NOW - 1000 }));
    expect(readRecord(local, NOW)).not.toBeNull();
  });

  it("the guest window rolls at most once a day; user records never roll", () => {
    const r = JSON.parse(record({ at: NOW - 3600_000 })) as SessionRecord;
    expect(rolled(r, NOW)).toBeNull();
    const old = JSON.parse(record({ at: NOW - 2 * 86_400_000 })) as SessionRecord;
    expect(rolled(old, NOW)).toMatchObject({ at: NOW, exp: NOW + GUEST_WINDOW_MS });
    expect(rolled({ ...old, k: "user" }, NOW)).toBeNull();
  });

  it("trigger settings: defaults for anything unreadable; the loader cache shape", () => {
    expect(parseTriggers(null).hotkey).toEqual({ enabled: true, combo: "Alt+Shift+O" });
    expect(parseTriggers({ hotkey: { combo: "bad" }, element: "yes" }).element).toBe(true);
    const t = parseTriggers({
      hotkey: { enabled: false, combo: "Ctrl+K" },
      floatingButton: true,
      storedSession: false,
    });
    expect(JSON.parse(triggerCache(t, NOW))).toEqual({ t: NOW, h: 0, b: 1, e: 1, s: 0 });
  });
});

describe("boot (§4.2) and the states of §4.1", () => {
  it("no session, invited only → askInvite; writes the loader's settings cache", async () => {
    const t = setup({ "GET /config": () => config() });
    await t.session.boot("explicit");
    expect(t.s().status).toBe("askInvite");
    expect(JSON.parse(t.local.get("c") ?? "")).toMatchObject({ h: "Alt+Shift+O", e: 1 });
    expect(t.calls.map((c) => c.route)).toEqual(["GET /config"]);
  });

  it("no session, anyone may comment → publicAnon, and no request beyond /config", async () => {
    const t = setup({ "GET /config": () => config({ access: { whoCanComment: "anyone" } }) });
    await t.session.boot("explicit");
    expect(t.s().status).toBe("publicAnon");
    expect(t.calls).toHaveLength(1);
  });

  it("stored session: /config and identify in parallel → signedIn with actor and can", async () => {
    const t = setup({
      "GET /config": () => config(),
      "POST /session": (_b, _o, token) =>
        token === GUEST_TOKEN ? widgetSession() : fail(401, "unauthenticated"),
    });
    t.local.set("s", record());
    await t.session.boot("session");
    expect(t.s()).toMatchObject({
      status: "signedIn",
      kind: "guest",
      actor: { name: "Gus" },
      can: { comment: true },
    });
    expect(t.calls.map((c) => c.route).sort()).toEqual(["GET /config", "POST /session"]);
    expect(t.token()).toBe(GUEST_TOKEN);
  });

  it("the guest window rolls on a successful identify", async () => {
    const t = setup({ "GET /config": () => config(), "POST /session": () => widgetSession() });
    t.local.set("s", record({ at: NOW - 2 * 86_400_000 }));
    await t.session.boot("session");
    expect(JSON.parse(t.local.get("s") ?? "")).toMatchObject({
      at: NOW,
      exp: NOW + GUEST_WINDOW_MS,
    });
  });

  it.each([
    [401, "unauthenticated"],
    [403, "forbidden"],
  ])(
    "stored session refused (%s) when opened by the stored session → deleted, ended",
    async (status, code) => {
      const t = setup({ "GET /config": () => config(), "POST /session": () => fail(status, code) });
      t.local.set("s", record());
      await t.session.boot("session");
      expect(t.s().status).toBe("ended");
      expect(t.local.get("s")).toBeNull();
      expect(t.broadcast).toHaveBeenCalled();
    },
  );

  it("stored session refused when opened explicitly → deleted, then the anonymous state", async () => {
    const t = setup({
      "GET /config": () => config(),
      "POST /session": () => fail(401, "unauthenticated"),
    });
    t.local.set("s", record());
    await t.session.boot("explicit");
    expect(t.s().status).toBe("askInvite");
    expect(t.local.get("s")).toBeNull();
  });

  it("an expired stored session is not even sent", async () => {
    const t = setup({ "GET /config": () => config() });
    t.local.set("s", record({ exp: NOW - 1 }));
    await t.session.boot("explicit");
    expect(t.calls.map((c) => c.route)).toEqual(["GET /config"]);
    expect(t.s().status).toBe("askInvite");
  });

  it("unavailable: refused origin (instance reachable) → origin card and a console hint", async () => {
    const t = setup({ "GET /config": () => fail(0, "network") }, { reachable: true });
    await t.session.boot("explicit");
    expect(t.s()).toMatchObject({
      status: "unavailable",
      unavailable: { reason: "origin", origin: "https://shop.test" },
    });
    expect(t.warn).toHaveBeenCalledOnce();
  });

  it("unavailable: instance unreachable → network card", async () => {
    const t = setup({ "GET /config": () => fail(0, "network") }, { reachable: false });
    await t.session.boot("explicit");
    expect(t.s()).toMatchObject({ status: "unavailable", unavailable: { reason: "network" } });
  });

  it("unavailable: a sandboxed frame (Origin null) → frame card, nothing requested", async () => {
    const t = setup({}, { origin: "null" });
    await t.session.boot("explicit");
    expect(t.s()).toMatchObject({ status: "unavailable", unavailable: { reason: "frame" } });
    expect(t.calls).toHaveLength(0);
  });

  it("memory-only storage is reported", async () => {
    const t = setup({ "GET /config": () => config() }, { persistent: false });
    await t.session.boot("explicit");
    expect(t.s().memoryOnly).toBe(true);
  });
});

describe("invites (§4.2 step 3, §4.3)", () => {
  it("guest invite → needName with inviter and project", async () => {
    const t = setup({ "GET /config": () => config(), LOOKUP: lookup(true) });
    t.tab.set("i", INVITE);
    await t.session.boot("explicit");
    expect(t.s()).toMatchObject({
      status: "needName",
      invite: { token: INVITE, inviter: "Olivia", project: "Shop", guestAllowed: true },
    });
  });

  it("account invite → inviteNeedsAccount", async () => {
    const t = setup({ "GET /config": () => config(), LOOKUP: lookup(false) });
    t.tab.set("i", INVITE);
    await t.session.boot("explicit");
    expect(t.s().status).toBe("inviteNeedsAccount");
  });

  it.each([
    ["unknown (404)", () => fail(404, "invite_not_found")],
    ["used up (410)", () => fail(410, "invite_unavailable")],
    ["for another project", lookup(true, "other")],
  ])("a dead invite: %s → the dead-invite card, token dropped", async (_, handler) => {
    const t = setup({ "GET /config": () => config(), LOOKUP: handler as Handler });
    t.tab.set("i", INVITE);
    await t.session.boot("explicit");
    expect(t.s().deadInvite).toBe(true);
    expect(t.tab.get("i")).toBeNull();
  });

  it("with a valid session the token is dropped and a toast names the person", async () => {
    const t = setup({ "GET /config": () => config(), "POST /session": () => widgetSession() });
    t.local.set("s", record());
    t.tab.set("i", INVITE);
    await t.session.boot("explicit");
    expect(t.s().status).toBe("signedIn");
    expect(t.tab.get("i")).toBeNull();
    expect(t.toasts).toEqual([S.alreadySignedIn("Gus")]);
    expect(t.calls.some((c) => c.route === "LOOKUP")).toBe(false);
  });

  it("inviteLink switched off → the token is dropped silently", async () => {
    const off = config();
    (off.settings.triggers as { inviteLink: boolean }).inviteLink = false;
    const t = setup({ "GET /config": () => off, LOOKUP: lookup(true) });
    t.tab.set("i", INVITE);
    await t.session.boot("explicit");
    expect(t.s().status).toBe("askInvite");
    expect(t.s().deadInvite).toBe(false);
    expect(t.tab.get("i")).toBeNull();
  });

  it("join: name cleaned and sent without a bearer; the session is stored and signedIn", async () => {
    const t = setup({
      "GET /config": () => config(),
      LOOKUP: lookup(true),
      "POST /session": (body) =>
        widgetSession({
          token: GUEST_TOKEN,
          actor: {
            type: "guest",
            id: "g9",
            name: (body as { name: string }).name,
            role: "reporter",
          },
        }),
    });
    t.tab.set("i", INVITE);
    await t.session.boot("explicit");
    expect(await t.session.join("   ")).toBe(S.enterName);
    expect(await t.session.join("  Gwen \u202Eguest ")).toBeNull();
    const sent = t.calls.find((c) => c.route === "POST /session");
    expect(sent).toMatchObject({ body: { inviteToken: INVITE, name: "Gwen guest" }, token: null });
    expect(t.s()).toMatchObject({
      status: "signedIn",
      kind: "guest",
      actor: { name: "Gwen guest" },
    });
    expect(JSON.parse(t.local.get("s") ?? "")).toMatchObject({
      v: 1,
      k: "guest",
      t: GUEST_TOKEN,
      n: "Gwen guest",
    });
    expect(t.tab.get("i")).toBeNull();
  });

  it("join refused: dead invite card; rate limited: minutes", async () => {
    const t = setup({
      "GET /config": () => config(),
      LOOKUP: lookup(true),
      "POST /session": () => fail(410, "invite_unavailable"),
    });
    t.tab.set("i", INVITE);
    await t.session.boot("explicit");
    expect(await t.session.join("Gwen")).toBeNull();
    expect(t.s().deadInvite).toBe(true);
    const r = setup({
      "GET /config": () => config(),
      LOOKUP: lookup(true),
      "POST /session": () => fail(429, "rate_limited", { retryAfter: 125 }),
    });
    r.tab.set("i", INVITE);
    await r.session.boot("explicit");
    expect(await r.session.join("Gwen")).toBe(S.tooManyAttempts(3));
  });
});

describe("sign-out and other tabs (§4.5)", () => {
  it("account: DELETE /session, record removed, broadcast; anonymous state", async () => {
    const t = setup({
      "GET /config": () => config(),
      "POST /session": () =>
        widgetSession({ actor: { type: "user", id: "u1", name: "Mo", role: "moderator" } }),
      "DELETE /session": () => undefined,
    });
    t.local.set("s", record({ k: "user", t: WIDGET_TOKEN }));
    await t.session.boot("session");
    expect(t.s().kind).toBe("user");
    await t.session.signOut();
    expect(t.calls.at(-1)).toMatchObject({ route: "DELETE /session", token: WIDGET_TOKEN });
    expect(t.local.get("s")).toBeNull();
    expect(t.s().status).toBe("askInvite");
    expect(t.broadcast).toHaveBeenCalled();
  });

  it("guest (forget me): no request, record removed", async () => {
    const t = setup({ "GET /config": () => config(), "POST /session": () => widgetSession() });
    t.local.set("s", record());
    await t.session.boot("session");
    await t.session.signOut();
    expect(t.calls.some((c) => c.route === "DELETE /session")).toBe(false);
    expect(t.local.get("s")).toBeNull();
  });

  it("another tab signed out or in: reread follows", async () => {
    const t = setup({ "GET /config": () => config(), "POST /session": () => widgetSession() });
    t.local.set("s", record());
    await t.session.boot("session");
    t.local.remove("s");
    await t.session.reread();
    expect(t.s().status).toBe("askInvite");
    t.local.set("s", record({ n: "Gus again" }));
    await t.session.reread();
    expect(t.s().status).toBe("signedIn");
  });

  it("another tab forgot the session while a composer is open here: ended, so the text is kept", async () => {
    const t = setup({ "GET /config": () => config(), "POST /session": () => widgetSession() });
    t.local.set("s", record());
    await t.session.boot("session");
    t.store.set({ composer: { target: "page" } });
    t.local.remove("s");
    await t.session.reread();
    expect(t.s().status).toBe("ended");
  });
});

describe("a slow instance (M5)", () => {
  it("/config timing out is 'Can't reach Overmark', never the allowed-domains card", async () => {
    const t = setup({ "GET /config": () => fail(0, "timeout") }, { reachable: true });
    await t.session.boot("explicit");
    expect(t.s()).toMatchObject({ status: "unavailable", unavailable: { reason: "network" } });
    expect(t.warn).not.toHaveBeenCalled();
  });
});

describe("revoked or changed mid-session (§4.7)", () => {
  const signedIn = async () => {
    const t = setup({ "GET /config": () => config(), "POST /session": () => widgetSession() });
    t.local.set("s", record());
    await t.session.boot("session");
    return t;
  };

  it("401 on any call → record deleted, ended", async () => {
    const t = await signedIn();
    t.session.onFailure({ status: 401, code: "unauthenticated" } as never, "read");
    expect(t.s().status).toBe("ended");
    expect(t.local.get("s")).toBeNull();
  });

  it("403 forbidden on identify → like 401", async () => {
    const t = await signedIn();
    t.session.onFailure({ status: 403, code: "forbidden" } as never, "identify");
    expect(t.s().status).toBe("ended");
  });

  it("403 forbidden on a write → re-identify to refresh can", async () => {
    let n = 0;
    const t = setup({
      "GET /config": () => config(),
      "POST /session": () =>
        widgetSession({
          can: { comment: n++ === 0, moderate: false, seeAll: true, mention: true },
        }),
    });
    t.local.set("s", record());
    await t.session.boot("session");
    expect(t.s().can?.comment).toBe(true);
    t.session.onFailure({ status: 403, code: "forbidden" } as never, "write");
    await vi.waitFor(() => expect(t.s().can?.comment).toBe(false));
    expect(t.s().status).toBe("signedIn");
  });

  it("refresh after a removal (403 on identify) ends the session", async () => {
    let removed = false;
    const t = setup({
      "GET /config": () => config(),
      "POST /session": () => (removed ? fail(403, "forbidden") : widgetSession()),
    });
    t.local.set("s", record());
    await t.session.boot("session");
    removed = true;
    await t.session.refresh();
    expect(t.s().status).toBe("ended");
  });
});
