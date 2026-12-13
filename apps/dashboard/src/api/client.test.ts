import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type FakeServer, fakeServer } from "../test/server";
import { ApiFailure, api, request, setUnauthenticatedHandler } from "./client";

// Dashboard design §2.3: error mapping, Retry-After, 204, network, one busy retry for GETs.

describe("api client", () => {
  let server: FakeServer;
  beforeEach(() => {
    server = fakeServer();
  });
  afterEach(() => {
    server.restore();
    setUnauthenticatedHandler(null);
    vi.useRealTimers();
  });

  it("sends JSON same-origin, no-store, and parses the answer", async () => {
    server.on("POST", "/api/v1/things", ({ body }) => ({ body: { got: body } }));
    const out = await api<{ got: unknown }>("POST", "/things", {
      body: { a: 1 },
      query: { x: "y", n: null },
    });
    expect(out).toEqual({ got: { a: 1 } });
    const call = server.calls[0];
    expect(call?.headers.get("content-type")).toBe("application/json");
    expect(call?.headers.get("accept")).toBe("application/json");
    const init = (globalThis.fetch as unknown as { mock: { calls: [string, RequestInit][] } }).mock
      .calls[0]?.[1];
    expect(init?.credentials).toBe("same-origin");
    expect(init?.cache).toBe("no-store");
    expect(
      (globalThis.fetch as unknown as { mock: { calls: [string][] } }).mock.calls[0]?.[0],
    ).toBe("/api/v1/things?x=y");
  });

  it("204 → undefined", async () => {
    server.on("DELETE", "/api/v1/x", () => ({ status: 204 }));
    expect(await api("DELETE", "/x")).toBeUndefined();
  });

  it.each([
    [400, { error: { code: "validation", message: "m", details: { issues: [] } } }, "validation"],
    [403, { error: { code: "csrf", message: "m" } }, "csrf"],
    [404, { error: { code: "not_found", message: "m" } }, "not_found"],
    [409, { error: { code: "slug_taken", message: "m" } }, "slug_taken"],
    [
      410,
      { error: { code: "invite_unavailable", message: "m", details: { reason: "used" } } },
      "invite_unavailable",
    ],
    [500, "not json", "internal"],
  ])("maps %i to code %s", async (status, body, code) => {
    server.on("GET", "/api/v1/x", () =>
      typeof body === "string" ? new Response(body, { status }) : { status, body },
    );
    const error = await api("GET", "/x").catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiFailure);
    expect(error).toMatchObject({ status, code });
  });

  it("Better Auth's { code } shape and its 429 with X-Retry-After", async () => {
    server.on("POST", "/api/auth/sign-in/email", () => ({
      status: 401,
      body: { code: "INVALID_EMAIL_OR_PASSWORD", message: "x" },
    }));
    const a = await request("/api/auth", "POST", "/sign-in/email", {
      body: {},
      quiet401: true,
    }).catch((e: unknown) => e);
    expect(a).toMatchObject({ status: 401, code: "INVALID_EMAIL_OR_PASSWORD" });
    server.on("POST", "/api/auth/sign-in/email", () => ({
      status: 429,
      body: { message: "slow" },
      headers: { "x-retry-after": "42" },
    }));
    const b = await request("/api/auth", "POST", "/sign-in/email", { body: {} }).catch(
      (e: unknown) => e,
    );
    expect(b).toMatchObject({ status: 429, code: "rate_limited", retryAfter: 42 });
  });

  it("reads Retry-After, else details.retryAfter", async () => {
    server.on("GET", "/api/v1/a", () => ({
      status: 429,
      body: { error: { code: "rate_limited", message: "" } },
      headers: { "retry-after": "7" },
    }));
    server.on("GET", "/api/v1/b", () => ({
      status: 429,
      body: { error: { code: "rate_limited", message: "", details: { retryAfter: 3.2 } } },
    }));
    expect(await api("GET", "/a").catch((e: unknown) => e)).toMatchObject({ retryAfter: 7 });
    expect(await api("GET", "/b").catch((e: unknown) => e)).toMatchObject({ retryAfter: 4 });
  });

  it("a network failure is code network", async () => {
    server.restore();
    const spy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new TypeError("Failed to fetch"));
    expect(await api("GET", "/x").catch((e: unknown) => e)).toMatchObject({
      status: 0,
      code: "network",
    });
    spy.mockRestore();
    server = fakeServer();
  });

  it("retries a busy GET once after Retry-After, never a write", async () => {
    vi.useFakeTimers();
    let n = 0;
    server.on("GET", "/api/v1/busy", () =>
      ++n === 1
        ? {
            status: 503,
            body: { error: { code: "busy", message: "" } },
            headers: { "retry-after": "1" },
          }
        : { body: { ok: true } },
    );
    const pending = api("GET", "/busy");
    await vi.advanceTimersByTimeAsync(1000);
    expect(await pending).toEqual({ ok: true });
    expect(n).toBe(2);
    let w = 0;
    server.on("POST", "/api/v1/busy", () => {
      w++;
      return { status: 503, body: { error: { code: "busy", message: "" } } };
    });
    await expect(api("POST", "/busy", { body: {} })).rejects.toMatchObject({ code: "busy" });
    expect(w).toBe(1);
  });

  it("a 401 calls the signed-out handler unless quiet", async () => {
    const seen: string[] = [];
    setUnauthenticatedHandler((f) => seen.push(f.code));
    server.on("GET", "/api/v1/me", () => ({
      status: 401,
      body: { error: { code: "unauthenticated", message: "" } },
    }));
    await api("GET", "/me").catch(() => {});
    await api("GET", "/me", { quiet401: true }).catch(() => {});
    expect(seen).toEqual(["unauthenticated"]);
  });
});
