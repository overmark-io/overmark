import { describe, expect, it, vi } from "vitest";
import { type AppState, initialState } from "../app/state";
import { createStore } from "../core/store";
import * as S from "../core/strings";
import { fakeApi, widgetSession } from "../test/fakes";
import { connectUrl, createConnector, newState } from "./connect";
import type { SessionController } from "./session";

// Widget design §4.6, the widget's half: the popup URL, and a message is accepted only from
// the instance's origin, from that popup, with this request's state.

const BASE = "https://feedback.test";
const PK = "pk_0123456789abcdefABCD";
const CODE = `omc_${"z".repeat(43)}`;

function setup(popup: { closed: boolean } | null = { closed: false }) {
  const store = createStore<AppState>(initialState());
  const { api, calls } = fakeApi({
    "POST /session": () =>
      widgetSession({
        token: `omw_${"w".repeat(43)}`,
        actor: { type: "user", id: "u", name: "Mo", role: "moderator" },
      }),
  });
  let listener: ((e: MessageEvent) => void) | null = null;
  const open = vi.fn(
    (_url: string, _name: string, _features: string) => popup as unknown as Window,
  );
  const adopt = vi.fn();
  const connector = createConnector({
    store,
    api,
    session: { adopt } as unknown as SessionController,
    base: BASE,
    pk: PK,
    win: {
      open,
      location: { origin: "https://shop.test" } as Location,
      crypto: globalThis.crypto,
      addEventListener: (_t, fn) => {
        listener = fn;
      },
      removeEventListener: () => {
        listener = null;
      },
    },
    setInterval,
    clearInterval,
    setTimeout,
    clearTimeout,
  });
  const state = () => new URL(open.mock.calls[0]?.[0] ?? "").searchParams.get("state");
  const send = (data: unknown, origin = BASE, source: unknown = popup) =>
    listener?.({ data, origin, source } as MessageEvent);
  return { store, calls, open, adopt, connector, state, send, listening: () => listener !== null };
}

describe("account sign-in, the widget's half", () => {
  it("state is 16 random bytes, base64url; the URL carries project, origin and state", () => {
    const s = newState(globalThis.crypto);
    expect(s).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(newState(globalThis.crypto)).not.toBe(s);
    expect(connectUrl(BASE, PK, "https://shop.test", s)).toBe(
      `${BASE}/widget/connect?project=${PK}&origin=https%3A%2F%2Fshop.test&state=${s}`,
    );
  });

  it("a blocked popup says so", () => {
    const t = setup(null);
    t.connector.start();
    expect(t.store.get().session.connect).toEqual({ state: "idle", error: S.popupBlocked });
  });

  it("opens a named popup and waits", () => {
    const t = setup();
    t.connector.start();
    expect(t.open).toHaveBeenCalledWith(
      expect.stringContaining("/widget/connect?"),
      "overmark-connect",
      "popup,width=480,height=640",
    );
    expect(t.store.get().session.connect.state).toBe("waiting");
  });

  it.each([
    [
      "another origin",
      (t: ReturnType<typeof setup>) =>
        t.send({ overmark: "connect", code: CODE, state: t.state() }, "https://evil.test"),
    ],
    [
      "another window",
      (t: ReturnType<typeof setup>) =>
        t.send({ overmark: "connect", code: CODE, state: t.state() }, BASE, {}),
    ],
    [
      "another state",
      (t: ReturnType<typeof setup>) =>
        t.send({ overmark: "connect", code: CODE, state: "x".repeat(22) }),
    ],
    [
      "another message type",
      (t: ReturnType<typeof setup>) => t.send({ overmark: "other", code: CODE, state: t.state() }),
    ],
    [
      "a malformed code",
      (t: ReturnType<typeof setup>) => t.send({ overmark: "connect", code: 5, state: t.state() }),
    ],
    ["no data", (t: ReturnType<typeof setup>) => t.send(null)],
  ])("ignores a message from %s", async (_, send) => {
    const t = setup();
    t.connector.start();
    send(t);
    await Promise.resolve();
    expect(t.calls).toHaveLength(0);
    expect(t.listening()).toBe(true);
  });

  it("the right message: redeems the code without a bearer and adopts the session; stops listening", async () => {
    const t = setup();
    t.connector.start();
    t.send({ overmark: "connect", code: CODE, state: t.state() });
    await vi.waitFor(() => expect(t.adopt).toHaveBeenCalledOnce());
    expect(t.calls).toEqual([{ route: "POST /session", body: { connectCode: CODE }, token: null }]);
    expect(t.adopt.mock.calls[0]?.[1]).toBe("user");
    expect(t.listening()).toBe(false);
  });

  it("a closed popup without a message returns the card to its button, with a line naming the COOP case", () => {
    vi.useFakeTimers();
    const popup = { closed: false };
    const t = setup(popup);
    t.connector.start();
    popup.closed = true;
    vi.advanceTimersByTime(500);
    expect(t.store.get().session.connect).toEqual({ state: "idle", error: S.popupClosed });
    expect(S.popupClosed).toContain("Cross-Origin-Opener-Policy");
    expect(t.listening()).toBe(false);
    vi.useRealTimers();
  });

  it("gives up after 5 minutes", () => {
    vi.useFakeTimers();
    const t = setup();
    t.connector.start();
    vi.advanceTimersByTime(5 * 60_000);
    expect(t.listening()).toBe(false);
    expect(t.store.get().session.connect.state).toBe("idle");
    vi.useRealTimers();
  });
});
