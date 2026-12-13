import { describe, expect, it, vi } from "vitest";
import { createClient } from "./client";
import { ApiFailure, messageFor } from "./errors";

// Widget design §4.8.

const BASE = "https://feedback.test";
const PK = "pk_0123456789abcdefABCD";

function client(responses: (Response | Error)[]) {
  const calls: [string, RequestInit][] = [];
  const fetchFn = vi.fn(async (url: string, init: RequestInit) => {
    calls.push([url, init]);
    const next = responses.shift();
    if (next instanceof Error) throw next;
    return next as Response;
  });
  const api = createClient({
    base: BASE,
    pk: PK,
    fetch: fetchFn as unknown as typeof fetch,
    setTimeout: ((fn: () => void) => setTimeout(fn, 0)) as unknown as typeof setTimeout,
    clearTimeout,
  });
  return { api, calls };
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("API client", () => {
  it("CORS, no credentials, no referrer, bearer only with a session, JSON only with a body", async () => {
    const { api, calls } = client([json(200, { ok: 1 }), json(200, {})]);
    await api.request("GET", "/config");
    api.setToken("omg_x");
    await api.request("POST", "/session", { body: { a: [1] } });
    const [url1, init1] = calls[0] as [string, RequestInit];
    expect(url1).toBe(`${BASE}/api/v1/w/${PK}/config`);
    expect(init1).toMatchObject({
      method: "GET",
      mode: "cors",
      credentials: "omit",
      cache: "default",
      referrerPolicy: "no-referrer",
    });
    expect(init1.headers).toEqual({});
    const [, init2] = calls[1] as [string, RequestInit];
    expect(init2).toMatchObject({ cache: "no-store", body: '{"a":[1]}' });
    expect(init2.headers).toEqual({
      Authorization: "Bearer omg_x",
      "Content-Type": "application/json",
    });
  });

  it("query parameters; anonymous requests drop the bearer", async () => {
    const { api, calls } = client([json(200, {}), json(200, {})]);
    api.setToken("omg_x");
    await api.request("GET", "/comments", {
      query: { url: "https://a.test/?x=1", limit: 100, cursor: undefined },
    });
    expect(calls[0]?.[0]).toBe(
      `${BASE}/api/v1/w/${PK}/comments?url=https%3A%2F%2Fa.test%2F%3Fx%3D1&limit=100`,
    );
    await api.request("POST", "/session", { body: {}, anonymous: true });
    expect(calls[1]?.[1].headers).toEqual({ "Content-Type": "application/json" });
  });

  it("failures carry status, code, details and retryAfter from the body", async () => {
    const { api } = client([
      json(429, { error: { code: "rate_limited", message: "x", details: { retryAfter: 12 } } }),
    ]);
    const error = await api.request("GET", "/people").catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiFailure);
    expect(error).toMatchObject({ status: 429, code: "rate_limited", retryAfter: 12 });
    expect(messageFor(error as ApiFailure)).toBe("Too many requests. Try again in 12 s.");
  });

  it("a network error is code network; 204 is undefined", async () => {
    const { api } = client([new TypeError("Failed to fetch"), new Response(null, { status: 204 })]);
    expect(await api.request("GET", "/x").catch((e: ApiFailure) => e.code)).toBe("network");
    expect(await api.request("DELETE", "/session")).toBeUndefined();
  });

  it("raw bytes go with their own type; blob answers resolve as a Blob; own timeout", async () => {
    const { api, calls } = client([
      json(201, { upload: { id: "a" } }),
      new Response(new Blob(["png"]), { status: 200 }),
    ]);
    const bytes = new Blob(["x"], { type: "image/webp" });
    await api.request("POST", "/uploads", { bytes, timeoutMs: 30_000 });
    const init = (calls[0] as [string, RequestInit])[1];
    expect(init.body).toBe(bytes);
    expect((init.headers as Record<string, string>)["Content-Type"]).toBe("image/webp");
    const got = await api.request<Blob>("GET", "/attachments/a", { blob: true });
    expect(got).toBeInstanceOf(Blob);
    expect(await got.text()).toBe("png");
  });

  it("a failed blob request still carries the server's code", async () => {
    const { api } = client([json(404, { error: { code: "not_found", message: "x" } })]);
    await expect(api.request("GET", "/attachments/a", { blob: true })).rejects.toMatchObject({
      status: 404,
      code: "not_found",
    });
  });

  it("503 busy is retried once, except where told not to", async () => {
    const busy = () =>
      json(503, { error: { code: "busy", message: "", details: { retryAfter: 1 } } });
    const a = client([busy(), json(200, { ok: true })]);
    expect(await a.api.request("GET", "/x")).toEqual({ ok: true });
    expect(a.calls).toHaveLength(2);
    const b = client([busy(), busy()]);
    expect(await b.api.request("GET", "/x").catch((e: ApiFailure) => e.code)).toBe("busy");
    expect(b.calls).toHaveLength(2);
    const c = client([busy()]);
    expect(
      await c.api
        .request("POST", "/comments", { body: {}, noRetry: true })
        .catch((e: ApiFailure) => e.code),
    ).toBe("busy");
    expect(c.calls).toHaveLength(1);
  });

  it("invite lookup goes to the public endpoint without a bearer", async () => {
    const { api, calls } = client([json(200, { invite: {} })]);
    api.setToken("omg_x");
    await api.lookupInvite("omi_abc");
    expect(calls[0]?.[0]).toBe(`${BASE}/api/v1/invites/lookup`);
    expect(calls[0]?.[1].headers).toEqual({ "Content-Type": "application/json" });
  });

  it("messages per code (§4.8); the server's message is never used", () => {
    const f = (code: string, details: Record<string, unknown> | null = null) =>
      new ApiFailure(400, code, "SERVER TEXT", details);
    expect(messageFor(f("validation", { mentions: [] }))).toBe(
      "Someone you mentioned can’t be mentioned here.",
    );
    expect(messageFor(f("validation"))).toBe(
      "That couldn’t be saved. Check the text and try again.",
    );
    expect(messageFor(f("conflict"), "reply")).toBe("This thread is full (200 replies).");
    expect(messageFor(f("plan_limit_reached"))).toBe("This project has reached its comment limit.");
    expect(messageFor(f("payload_too_large"))).toBe("That’s too long to send.");
    for (const code of ["busy", "internal", "network"])
      expect(messageFor(f(code))).toBe("Couldn’t reach Overmark. Try again.");
  });
});

describe("timeouts (M5)", () => {
  it("no answer within the timeout is code timeout, not network", async () => {
    const api = createClient({
      base: "https://x.test",
      pk: "pk_0123456789abcdefABCD",
      fetch: (_url, init) =>
        new Promise((_, reject) =>
          init?.signal?.addEventListener("abort", () =>
            reject(new DOMException("aborted", "AbortError")),
          ),
        ),
      setTimeout,
      clearTimeout,
      timeoutMs: 10,
    });
    await expect(api.request("GET", "/config")).rejects.toMatchObject({ code: "timeout" });
    expect(messageFor(new ApiFailure(0, "timeout", ""))).toBe(
      "Couldn’t reach Overmark. Try again.",
    );
  });
});

describe("unreadable success bodies", () => {
  it("a 200 whose body cannot be read is a network failure", async () => {
    const api = createClient({
      base: "https://x.test",
      pk: "pk_0123456789abcdefABCD",
      fetch: async () => new Response("{trunc", { status: 200 }),
      setTimeout,
      clearTimeout,
    });
    await expect(api.request("GET", "/comments/c1")).rejects.toMatchObject({ code: "network" });
  });
});
