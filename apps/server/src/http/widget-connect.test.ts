import { createHash } from "node:crypto";
import { schema } from "@overmark/db";
import { apiErrorSchema, type WidgetSession } from "@overmark/shared";
import { and, eq, isNotNull } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createTestApp,
  type SignedIn,
  sessionCookie,
  TEST_ORIGIN,
  TEST_PASSWORD,
  TEST_RATE_LIMITS,
} from "../test/harness";
import { insertProject, waitFor } from "../test/helpers";
import { createWorld, publicKeyOf, type World, widgetCall } from "../test/world";
import { databaseReachable } from "../test-db";
import { hashToken } from "../tokens";
import { HANDOFF_SCRIPT, HANDOFF_SCRIPT_HASH } from "./pages";

// Widget design §4.6 and §11.2 (part A): the connect popup pages, approve and redeem, and the
// widget token. Like every widget route, the new session forms are tried with the allowed
// Origin, a look-alike, none, a cookie only, a token of another project and revoked access.

const reachable = await databaseReachable();

const SHOP = "https://shop.test";
const OTHER = "https://other.test"; // also allowed on P1
const BLOG = "https://blog.test"; // P2 only
const STATE = "state_0123456789abcdef";
const FORM = { "content-type": "application/x-www-form-urlencoded" };

async function json<T>(res: Response): Promise<T> {
  return (await res.json()) as T;
}

const dataAttr = (html: string, name: string) =>
  new RegExp(`data-${name}="([^"]*)"`).exec(html)?.[1] ?? null;

describe.skipIf(!reachable)("widget account sign-in (widget design §4.6)", () => {
  let w: World;
  let pk: { P1: string; P2: string; X1: string };

  beforeAll(async () => {
    w = await createWorld();
    await w.t.db
      .update(schema.project)
      .set({ allowedDomains: ["shop.test", "other.test"] })
      .where(eq(schema.project.id, w.P1));
    await w.t.db
      .update(schema.project)
      .set({ allowedDomains: ["blog.test", "shop.test"] })
      .where(eq(schema.project.id, w.P2));
    pk = {
      P1: await publicKeyOf(w, w.P1),
      P2: await publicKeyOf(w, w.P2),
      X1: await publicKeyOf(w, w.X1),
    };
  });
  afterAll(() => w?.t.close());

  const params = (over: Record<string, string> = {}) =>
    new URLSearchParams({ project: pk.P1, origin: SHOP, state: STATE, ...over });

  const getPage = (cookie: string | null, over: Record<string, string> = {}) =>
    w.t.request(`/widget/connect?${params(over)}`, { headers: cookie ? { cookie } : {} });

  const post = (
    path: string,
    fields: Record<string, string>,
    headers: Record<string, string> = {},
  ) =>
    w.t.request(`/widget/connect${path}`, {
      method: "POST",
      headers: { ...FORM, origin: TEST_ORIGIN, ...headers },
      body: new URLSearchParams(fields).toString(),
    });

  /** Approves in the popup as `user` and returns the code from the hand-off page. */
  const approve = async (user: SignedIn, over: Record<string, string> = {}) => {
    const res = await post("", Object.fromEntries(params(over)), { cookie: user.cookie });
    expect(res.status).toBe(200);
    const code = dataAttr(await res.text(), "code");
    if (!code) throw new Error("no code on the hand-off page");
    return code;
  };

  const redeem = (code: string, origin: string | null = SHOP, key = pk.P1, extra = {}) =>
    widgetCall(w, key, origin, null, "POST", "/session", { connectCode: code }, extra);

  /** The full flow: a widget token for `user` on P1 from SHOP. */
  const signIn = async (user: SignedIn) => {
    const res = await redeem(await approve(user));
    expect(res.status).toBe(201);
    return json<WidgetSession>(res);
  };

  describe("GET /widget/connect", () => {
    const invalid = [
      ["a malformed key", { project: "pk_short" }],
      ["an unknown project", { project: `pk_${"z".repeat(20)}` }],
      ["an origin that is not allowed", { origin: "https://evil.test" }],
      ["a look-alike origin", { origin: "https://shop.test.evil.test" }],
      ["an origin with a path", { origin: `${SHOP}/` }],
      ["an origin with a different case", { origin: "https://SHOP.test" }],
      ["a non-http origin", { origin: "javascript:alert(1)" }],
      ["an allowed origin of another project", { origin: BLOG }],
      ["a short state", { state: "abc" }],
      ["a state with other characters", { state: "state<script>01234567" }],
    ] as const;

    it.each(invalid)("%s → the one invalid page", async (_, over) => {
      const res = await getPage(w.users.mod.cookie, over);
      expect(res.status).toBe(400);
      const html = await res.text();
      expect(html).toContain("This sign-in link is not valid");
      expect(html).not.toContain("<form");
    });

    it("without a session: the sign-in page with labelled fields and the parameters hidden", async () => {
      const res = await getPage(null);
      expect(res.status).toBe(200);
      const html = await res.text();
      expect(html).toContain("Sign in to Overmark");
      expect(html).toMatch(/<label class="field"><span>Email<\/span><input type="email"/);
      expect(html).toMatch(/<span>Password<\/span><input type="password"[^>]*current-password/);
      expect(html).toContain('action="/widget/connect/sign-in"');
      expect(html).toContain(`name="project" value="${pk.P1}"`);
      expect(html).toContain(`name="origin" value="${SHOP}"`);
      expect(html).toContain(`name="state" value="${STATE}"`);
      // Email is off in this world: no magic-link form and no reset link.
      expect(html).not.toContain("/widget/connect/magic");
      expect(html).not.toContain("Forgot password?");
    });

    it("a user without access sees which account has none, and can switch", async () => {
      const html = await (await getPage(w.users.stranger.cookie)).text();
      expect(html).toContain(
        "<strong>stranger@x.test</strong> has no access to <strong>Shop</strong>",
      );
      expect(html).toContain('action="/widget/connect/sign-out"');
      expect(html).not.toContain('action="/widget/connect"');
    });

    it("a user with access sees the consent page naming the site, account and project", async () => {
      const html = await (await getPage(w.users.mod.cookie)).text();
      expect(html).toContain("Sign in to Overmark on shop.test");
      expect(html).toContain("<strong>Moderator</strong> (mod@x.test)");
      expect(html).toContain("comments on <strong>Shop</strong> as you");
      expect(html).toContain('action="/widget/connect"');
      expect(html).toContain(">Continue</button>");
      expect(html).toContain(">Use another account</button>");
    });

    it("a bearer is never a session here; nothing is minted on GET", async () => {
      const before = await w.t.db.select().from(schema.widgetSession);
      const res = await w.t.request(`/widget/connect?${params()}`, {
        headers: { authorization: `Bearer ${w.users.mod.bearer}` },
      });
      expect(await res.text()).toContain("Sign in to Overmark");
      expect(await w.t.db.select().from(schema.widgetSession)).toHaveLength(before.length);
    });

    it("headers: no framing, no caching, no script, and COOP unsafe-none instead of same-origin", async () => {
      for (const cookie of [null, w.users.mod.cookie]) {
        const res = await getPage(cookie);
        expect(res.headers.get("cross-origin-opener-policy")).toBe("unsafe-none");
        expect(res.headers.get("x-frame-options")).toBe("DENY");
        expect(res.headers.get("cache-control")).toBe("no-store");
        expect(res.headers.get("referrer-policy")).toBe("same-origin");
        expect(res.headers.get("x-content-type-options")).toBe("nosniff");
        const csp = res.headers.get("content-security-policy") ?? "";
        expect(csp).toContain("default-src 'none'");
        expect(csp).toContain("frame-ancestors 'none'");
        expect(csp).toContain("form-action 'self'");
        expect(csp).toContain("base-uri 'none'");
        expect(csp).not.toContain("script-src");
        expect(await res.text()).not.toContain("<script");
      }
    });
  });

  describe("POST /widget/connect (approve)", () => {
    it("refuses a missing or foreign Origin and a non-form body, without minting", async () => {
      const count = async () => (await w.t.db.select().from(schema.widgetSession)).length;
      const before = await count();
      const fields = Object.fromEntries(params());
      for (const origin of [undefined, "https://shop.test", "null", "http://localhost:3101"]) {
        const headers: Record<string, string> = { ...FORM, cookie: w.users.mod.cookie };
        if (origin) headers.origin = origin;
        const res = await w.t.request("/widget/connect", {
          method: "POST",
          headers,
          body: new URLSearchParams(fields).toString(),
        });
        expect(res.status, String(origin)).toBe(403);
        expect(res.headers.get("cross-origin-opener-policy")).toBe("unsafe-none");
      }
      const asJson = await w.t.request("/widget/connect", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: TEST_ORIGIN,
          cookie: w.users.mod.cookie,
        },
        body: JSON.stringify(fields),
      });
      expect(asJson.status).toBe(415);
      expect(await count()).toBe(before);
    });

    it("without a cookie session (or with a bearer only) shows the sign-in page", async () => {
      const fields = Object.fromEntries(params());
      const variants: Record<string, string>[] = [
        {},
        { authorization: `Bearer ${w.users.mod.bearer}` },
      ];
      for (const headers of variants) {
        const res = await post("", fields, headers);
        expect(await res.text()).toContain('action="/widget/connect/sign-in"');
      }
    });

    it("re-validates the parameters from the body", async () => {
      const res = await post("", Object.fromEntries(params({ origin: "https://evil.test" })), {
        cookie: w.users.mod.cookie,
      });
      expect(res.status).toBe(400);
      expect(await res.text()).toContain("This sign-in link is not valid");
    });

    it("a user without access gets the no-access page and no code", async () => {
      const res = await post("", Object.fromEntries(params()), { cookie: w.users.stranger.cookie });
      const html = await res.text();
      expect(html).toContain("has no access");
      expect(html).not.toContain("data-code");
    });

    it("the hand-off page: one hashed static script posting to the validated origin, a pending row, an audit entry", async () => {
      const res = await post("", Object.fromEntries(params()), { cookie: w.users.mod.cookie });
      expect(res.status).toBe(200);
      expect(res.headers.get("cross-origin-opener-policy")).toBe("unsafe-none");
      const csp = res.headers.get("content-security-policy") ?? "";
      const expected = createHash("sha256").update(HANDOFF_SCRIPT).digest("base64");
      expect(HANDOFF_SCRIPT_HASH).toBe(expected);
      expect(csp).toContain(`script-src 'sha256-${expected}'`);
      const html = await res.text();
      expect(html.match(/<script/g)).toHaveLength(1);
      expect(html).toContain(`>${HANDOFF_SCRIPT}</script>`);
      expect(HANDOFF_SCRIPT).toContain(
        'postMessage({overmark:"connect",code:d.code,state:d.state},d.origin)',
      );
      expect(dataAttr(html, "origin")).toBe(SHOP);
      expect(dataAttr(html, "state")).toBe(STATE);
      const code = dataAttr(html, "code") ?? "";
      expect(code).toMatch(/^omc_[A-Za-z0-9_-]{43}$/);
      expect(html).toContain("This window can't reach the site");

      const [row] = await w.t.db
        .select()
        .from(schema.widgetSession)
        .where(eq(schema.widgetSession.codeHash, hashToken(code)));
      expect(row).toMatchObject({
        userId: w.users.mod.userId,
        projectId: w.P1,
        origin: SHOP,
        tokenHash: null,
      });
      expect(row?.codeExpiresAt?.getTime()).toBeGreaterThan(Date.now() + 50_000);
      expect(row?.codeExpiresAt?.getTime()).toBeLessThanOrEqual(Date.now() + 60_000);
      const [session] = await w.t.db
        .select({ id: schema.session.id })
        .from(schema.session)
        .where(
          eq(
            schema.session.token,
            decodeURIComponent(w.users.mod.cookie.split("=")[1] ?? "").split(".")[0] ?? "",
          ),
        );
      expect(row?.authSessionId).toBe(session?.id);
      const audit = await w.t.db
        .select()
        .from(schema.auditLog)
        .where(
          and(
            eq(schema.auditLog.action, "widget.connect"),
            eq(schema.auditLog.actorId, w.users.mod.userId),
          ),
        );
      expect(audit.at(-1)).toMatchObject({ projectId: w.P1, meta: { origin: SHOP } });
    });

    it("the HTML-escaped values cannot break out of their attributes", async () => {
      // `state` and `origin` only pass their patterns; the page escapes them anyway.
      const html = await (
        await post("", Object.fromEntries(params()), { cookie: w.users.mod.cookie })
      ).text();
      expect(html).not.toMatch(/data-[a-z]+="[^"]*[<>'][^"]*"/);
    });

    it("drops expired pending rows when approving", async () => {
      const code = await approve(w.users.rep);
      await w.t.db
        .update(schema.widgetSession)
        .set({ codeExpiresAt: new Date(Date.now() - 1000) })
        .where(eq(schema.widgetSession.codeHash, hashToken(code)));
      await approve(w.users.rep);
      const stale = await w.t.db
        .select()
        .from(schema.widgetSession)
        .where(eq(schema.widgetSession.codeHash, hashToken(code)));
      expect(stale).toHaveLength(0);
    });
  });

  describe("POST /widget/connect/sign-in and /sign-out", () => {
    it("right password: 303 to the GET with the session cookie, then the consent page", async () => {
      const res = await post("/sign-in", {
        ...Object.fromEntries(params()),
        email: "mod@x.test",
        password: TEST_PASSWORD,
      });
      expect(res.status).toBe(303);
      expect(res.headers.get("location")).toBe(`/widget/connect?${params()}`);
      const cookie = sessionCookie(res);
      const html = await (await getPage(cookie)).text();
      expect(html).toContain("Sign in to Overmark on shop.test");
    });

    it("wrong password, unknown address, missing fields: one message, 400, no cookie", async () => {
      for (const [email, password] of [
        ["mod@x.test", "wrong password!"],
        ["nobody-here@x.test", TEST_PASSWORD],
        ["", ""],
        ["mod@x.test\u0000", TEST_PASSWORD],
      ]) {
        const res = await post("/sign-in", {
          ...Object.fromEntries(params()),
          email: email as string,
          password: password as string,
        });
        expect(res.status).toBe(400);
        expect(res.headers.getSetCookie()).toHaveLength(0);
        const html = await res.text();
        expect(html).toContain("Email or password is wrong.");
        expect(html).toContain('role="alert"');
      }
    });

    it("refuses a cross-site sign-in post (login CSRF)", async () => {
      const res = await post(
        "/sign-in",
        { ...Object.fromEntries(params()), email: "mod@x.test", password: TEST_PASSWORD },
        { origin: SHOP },
      );
      expect(res.status).toBe(403);
      expect(res.headers.getSetCookie()).toHaveLength(0);
    });

    it("sign-out ends the dashboard session, and with it every widget token it approved", async () => {
      const u = await w.t.signIn("mod@x.test");
      const session = await json<WidgetSession>(await redeem(await approve(u)));
      expect((await widgetCall(w, pk.P1, SHOP, session.token, "POST", "/session", {})).status).toBe(
        200,
      );
      const res = await post("/sign-out", Object.fromEntries(params()), { cookie: u.cookie });
      expect(res.status).toBe(303);
      expect(res.headers.get("location")).toBe(`/widget/connect?${params()}`);
      expect(res.headers.getSetCookie().join(";")).toMatch(/overmark\.session_token=;/);
      const after = await widgetCall(w, pk.P1, SHOP, session.token, "POST", "/session", {});
      expect(after.status).toBe(401);
    });

    it("rate limits every connect POST per address", async () => {
      const t2 = w.t.rebuild({
        rateLimits: { ...TEST_RATE_LIMITS, widgetConnectIp: { max: 2, windowMs: 60_000 } },
      });
      const send = () =>
        t2.request("/widget/connect/sign-in", {
          method: "POST",
          headers: { ...FORM, origin: TEST_ORIGIN },
          body: new URLSearchParams({
            ...Object.fromEntries(params()),
            email: "mod@x.test",
            password: "wrong password!",
          }).toString(),
        });
      expect((await send()).status).toBe(400);
      expect((await send()).status).toBe(400);
      const third = await send();
      expect(third.status).toBe(429);
      expect(await third.text()).toContain("Too many attempts");
    });
  });

  describe("approve and redeem", () => {
    it("redeems once for a widget token that identifies the user, with its expiry", async () => {
      const res = await redeem(await approve(w.users.mod));
      expect(res.status).toBe(201);
      expect(res.headers.get("access-control-allow-origin")).toBe(SHOP);
      const body = await json<WidgetSession>(res);
      expect(body.token).toMatch(/^omw_[A-Za-z0-9_-]{43}$/);
      expect(body.actor).toMatchObject({ type: "user", id: w.users.mod.userId, role: "moderator" });
      expect(body.can).toEqual({ comment: true, moderate: true, seeAll: true, mention: true });
      const expires = Date.parse(body.expiresAt ?? "");
      expect(expires).toBeGreaterThan(Date.now() + 13.9 * 86_400_000);
      expect(expires).toBeLessThanOrEqual(Date.now() + 14 * 86_400_000 + 1000);
      const [row] = await w.t.db
        .select()
        .from(schema.widgetSession)
        .where(eq(schema.widgetSession.tokenHash, hashToken(body.token ?? "")));
      expect(row).toMatchObject({ codeHash: null, codeExpiresAt: null, origin: SHOP });
    });

    it("a code works once, also under 20 parallel redemptions", async () => {
      const code = await approve(w.users.mod);
      const results = await Promise.all(Array.from({ length: 20 }, () => redeem(code)));
      expect(results.filter((r) => r.status === 201)).toHaveLength(1);
      for (const r of results.filter((r) => r.status !== 201)) {
        expect(r.status).toBe(401);
        expect(apiErrorSchema.parse(await r.json()).error.code).toBe("unauthenticated");
      }
      expect((await redeem(code)).status).toBe(401);
    });

    it("an expired code → 401", async () => {
      const code = await approve(w.users.mod);
      await w.t.db
        .update(schema.widgetSession)
        .set({ codeExpiresAt: new Date(Date.now() - 1) })
        .where(eq(schema.widgetSession.codeHash, hashToken(code)));
      expect((await redeem(code)).status).toBe(401);
    });

    it("another project's key (allowed there) → 401, and the code stays unused", async () => {
      const code = await approve(w.users.mod);
      expect((await redeem(code, SHOP, pk.P2)).status).toBe(401);
      expect((await redeem(code)).status).toBe(201);
    });

    it("another allowed origin of the same project → 401", async () => {
      const code = await approve(w.users.mod);
      expect((await redeem(code, OTHER)).status).toBe(401);
      expect((await redeem(code)).status).toBe(201);
    });

    it("the origin removed from the allowed domains between approve and redeem → 403 origin_not_allowed", async () => {
      const code = await approve(w.users.mod);
      await w.t.db
        .update(schema.project)
        .set({ allowedDomains: ["other.test"] })
        .where(eq(schema.project.id, w.P1));
      try {
        const res = await redeem(code);
        expect(res.status).toBe(403);
        expect(apiErrorSchema.parse(await res.json()).error.code).toBe("origin_not_allowed");
      } finally {
        await w.t.db
          .update(schema.project)
          .set({ allowedDomains: ["shop.test", "other.test"] })
          .where(eq(schema.project.id, w.P1));
      }
    });

    it("approval re-checks access inside its transaction: a member removed before approval gets no code", async () => {
      const u = await w.t.user(`late-${Date.now()}@x.test`, "Late");
      await w.t.db
        .insert(schema.projectMember)
        .values({ projectId: w.P1, userId: u.userId, role: "reporter" });
      const html = await (await getPage(u.cookie)).text();
      expect(html).toContain("Continue");
      await w.t.db
        .delete(schema.projectMember)
        .where(
          and(eq(schema.projectMember.projectId, w.P1), eq(schema.projectMember.userId, u.userId)),
        );
      const res = await post("", Object.fromEntries(params()), { cookie: u.cookie });
      expect(await res.text()).not.toContain("data-code");
    });

    it("a code is refused with a bearer, and refuses a malformed body", async () => {
      const code = await approve(w.users.mod);
      const withBearer = await widgetCall(w, pk.P1, SHOP, w.guests.p1.token, "POST", "/session", {
        connectCode: code,
      });
      expect(withBearer.status).toBe(400);
      for (const body of [
        { connectCode: "short" },
        { connectCode: code, name: "x" },
        { connectCode: 5 },
      ]) {
        expect((await widgetCall(w, pk.P1, SHOP, null, "POST", "/session", body)).status).toBe(400);
      }
      expect((await redeem(code)).status).toBe(201);
    });
  });

  describe("the brief for the new session forms: Origin, cookie, other project, revocation", () => {
    it("allowed Origin → CORS for exactly that origin; look-alike, foreign and missing → 403 without CORS", async () => {
      for (const origin of [
        "https://shop.test.evil.test",
        "https://evilshop.test",
        "null",
        "https://evil.test",
      ]) {
        const code = await approve(w.users.mod);
        const res = await redeem(code, origin);
        expect(res.status, origin).toBe(403);
        expect(res.headers.get("access-control-allow-origin")).toBeNull();
        expect((await redeem(code)).status).toBe(201);
      }
      const code = await approve(w.users.mod);
      const missing = await redeem(code, null);
      expect(missing.status).toBe(403);
      // Same-origin without Origin passes CORS but cannot match the stored origin.
      const sameOrigin = await redeem(code, null, pk.P1, { "sec-fetch-site": "same-origin" });
      expect(sameOrigin.status).toBe(403);
      expect((await redeem(code)).status).toBe(201);
    });

    it("cookie-only requests: no session from a cookie, DELETE does nothing", async () => {
      const session = await signIn(w.users.mod);
      const cookieOnly = await widgetCall(
        w,
        pk.P1,
        SHOP,
        null,
        "POST",
        "/session",
        {},
        {
          cookie: w.users.mod.cookie,
        },
      );
      expect(cookieOnly.status).toBe(401);
      const del = await widgetCall(w, pk.P1, SHOP, null, "DELETE", "/session", undefined, {
        cookie: w.users.mod.cookie,
      });
      expect(del.status).toBe(204);
      expect((await widgetCall(w, pk.P1, SHOP, session.token, "POST", "/session", {})).status).toBe(
        200,
      );
    });

    it("works on its own project's widget routes from its origin", async () => {
      const { token } = await signIn(w.users.rep);
      const call = (method: string, path: string, body?: unknown) =>
        widgetCall(w, pk.P1, SHOP, token, method, path, body);
      expect((await call("POST", "/session", {})).status).toBe(200);
      expect((await call("GET", `/comments?url=${encodeURIComponent(`${SHOP}/x`)}`)).status).toBe(
        200,
      );
      expect((await call("GET", "/inbox/counts")).status).toBe(200);
      expect((await call("GET", "/people")).status).toBe(200);
      const created = await call("POST", "/comments", {
        body: "via widget token",
        url: `${SHOP}/wt`,
      });
      expect(created.status).toBe(201);
    });

    it("another project's key → 401 (also where the origin is allowed); another origin → 401", async () => {
      const { token } = await signIn(w.users.owner);
      for (const [key, origin] of [
        [pk.P2, SHOP],
        [pk.P2, BLOG],
        [pk.P1, OTHER],
        [pk.P1, TEST_ORIGIN],
      ] as const) {
        const res = await widgetCall(w, key, origin, token, "GET", "/inbox/counts");
        expect(res.status, `${key} ${origin}`).toBe(401);
        expect(apiErrorSchema.parse(await res.json()).error.code).toBe("unauthenticated");
      }
      expect((await widgetCall(w, pk.X1, SHOP, token, "GET", "/inbox/counts")).status).toBe(403);
    });

    it("is 401 on every REST route, /me and /api/auth", async () => {
      const { token } = await signIn(w.users.owner);
      const bearer = { authorization: `Bearer ${token}` };
      for (const path of [
        "/api/v1/me",
        `/api/v1/projects/${w.P1}`,
        `/api/v1/projects/${w.P1}/comments`,
        `/api/v1/organizations/${w.O1}`,
        `/api/v1/organizations/${w.O1}/api-keys`,
        "/api/v1/inbox/counts",
      ]) {
        const res = await w.t.request(path, { headers: bearer });
        expect(res.status, path).toBe(401);
        expect(apiErrorSchema.parse(await res.json()).error.message).toBe(
          "This token only works in the widget.",
        );
      }
      const write = await w.t.request(`/api/v1/projects/${w.P1}/comments`, {
        method: "POST",
        headers: { ...bearer, "content-type": "application/json" },
        body: JSON.stringify({ body: "x", url: `${SHOP}/rest` }),
      });
      expect(write.status).toBe(401);
      for (const path of ["/api/auth/get-session", "/api/auth/list-sessions"]) {
        expect((await w.t.request(path, { headers: bearer })).status, path).toBe(401);
      }
    });

    it("ends with DELETE /session (204), and DELETE needs no body", async () => {
      const { token } = await signIn(w.users.mod);
      const del = await widgetCall(w, pk.P1, SHOP, token, "DELETE", "/session");
      expect(del.status).toBe(204);
      expect(del.headers.get("access-control-allow-origin")).toBe(SHOP);
      expect((await widgetCall(w, pk.P1, SHOP, token, "POST", "/session", {})).status).toBe(401);
      const rows = await w.t.db
        .select()
        .from(schema.widgetSession)
        .where(eq(schema.widgetSession.tokenHash, hashToken(token ?? "")));
      expect(rows).toHaveLength(0);
      // A guest token or no token: 204, nothing happens.
      expect(
        (await widgetCall(w, pk.P1, SHOP, w.guests.p1.token, "DELETE", "/session")).status,
      ).toBe(204);
      expect(
        (await widgetCall(w, pk.P1, SHOP, w.guests.p1.token, "POST", "/session", {})).status,
      ).toBe(200);
      expect((await widgetCall(w, pk.P1, SHOP, null, "DELETE", "/session")).status).toBe(204);
    });

    it("DELETE with a token of another project → 401 and the token survives", async () => {
      const { token } = await signIn(w.users.owner);
      expect((await widgetCall(w, pk.P2, SHOP, token, "DELETE", "/session")).status).toBe(401);
      expect((await widgetCall(w, pk.P1, SHOP, token, "POST", "/session", {})).status).toBe(200);
    });

    it("ends when the dashboard session is revoked", async () => {
      const u = await w.t.signIn("rep@x.test");
      const { token } = await redeem(await approve(u)).then((r) => json<WidgetSession>(r));
      expect((await widgetCall(w, pk.P1, SHOP, token, "POST", "/session", {})).status).toBe(200);
      const revoke = await w.t.request("/api/auth/revoke-sessions", {
        method: "POST",
        headers: { "content-type": "application/json", origin: TEST_ORIGIN, cookie: u.cookie },
        body: "{}",
      });
      expect(revoke.status).toBe(200);
      expect((await widgetCall(w, pk.P1, SHOP, token, "POST", "/session", {})).status).toBe(401);
    });

    it("ends when the dashboard session expires, and when its own expiry passes", async () => {
      const a = await w.t.signIn("rep@x.test");
      const first = await redeem(await approve(a)).then((r) => json<WidgetSession>(r));
      const [row] = await w.t.db
        .select({ authSessionId: schema.widgetSession.authSessionId })
        .from(schema.widgetSession)
        .where(eq(schema.widgetSession.tokenHash, hashToken(first.token ?? "")));
      await w.t.db
        .update(schema.session)
        .set({ expiresAt: new Date(Date.now() - 1000) })
        .where(eq(schema.session.id, row?.authSessionId ?? ""));
      expect((await widgetCall(w, pk.P1, SHOP, first.token, "POST", "/session", {})).status).toBe(
        401,
      );

      const b = await w.t.signIn("rep@x.test");
      const second = await redeem(await approve(b)).then((r) => json<WidgetSession>(r));
      await w.t.db
        .update(schema.widgetSession)
        .set({ expiresAt: new Date(Date.now() - 1000) })
        .where(eq(schema.widgetSession.tokenHash, hashToken(second.token ?? "")));
      expect((await widgetCall(w, pk.P1, SHOP, second.token, "POST", "/session", {})).status).toBe(
        401,
      );
    });

    it("role removal → 403 at once on reads, identify and writes", async () => {
      const u = await w.t.user(`wt-${Date.now()}@x.test`, "Widget Token Member");
      await w.t.db
        .insert(schema.projectMember)
        .values({ projectId: w.P1, userId: u.userId, role: "moderator" });
      const { token } = await redeem(await approve(u)).then((r) => json<WidgetSession>(r));
      expect((await widgetCall(w, pk.P1, SHOP, token, "GET", "/inbox/counts")).status).toBe(200);
      await w.call(w.users.padmin, "DELETE", `/projects/${w.P1}/members/${u.userId}`);
      expect((await widgetCall(w, pk.P1, SHOP, token, "GET", "/inbox/counts")).status).toBe(403);
      expect((await widgetCall(w, pk.P1, SHOP, token, "POST", "/session", {})).status).toBe(403);
      expect(
        (
          await widgetCall(w, pk.P1, SHOP, token, "POST", "/comments", {
            body: "x",
            url: `${SHOP}/z`,
          })
        ).status,
      ).toBe(403);
    });

    it("a garbage widget token → 401 on the widget API", async () => {
      expect(
        (await widgetCall(w, pk.P1, SHOP, "omw_nonsense", "GET", "/inbox/counts")).status,
      ).toBe(401);
    });
  });
});

describe.skipIf(!reachable)("widget connect with email on", () => {
  it("magic link: sends the email, shows the self-refreshing check-email page; unverified password sign-in names the fix", async () => {
    const t = await createTestApp({ email: true, openSignup: true });
    try {
      const signUp = await t.signUp("magic@x.test", { name: "Magic" });
      expect(signUp.status).toBe(200);
      const [user] = await t.db
        .select()
        .from(schema.user)
        .where(eq(schema.user.email, "magic@x.test"));
      const orgId = "org_magic";
      await t.db
        .insert(schema.organization)
        .values({ id: orgId, name: "M", slug: "m", createdAt: new Date() });
      const projectId = await insertProject(t.db, orgId, "Magic Shop");
      await t.db
        .update(schema.project)
        .set({ allowedDomains: ["shop.test"] })
        .where(eq(schema.project.id, projectId));
      await t.db
        .insert(schema.projectMember)
        .values({ projectId, userId: user?.id ?? "", role: "reporter" });
      const [p] = await t.db
        .select({ key: schema.project.publicKey })
        .from(schema.project)
        .where(eq(schema.project.id, projectId));
      const fields = { project: p?.key ?? "", origin: SHOP, state: STATE };
      const q = new URLSearchParams(fields);

      const page = await (await t.request(`/widget/connect?${q}`)).text();
      expect(page).toContain('action="/widget/connect/magic"');
      // Dashboard design SA10: the dashboard's reset page, in a new tab so the popup keeps its opener.
      expect(page).toContain(
        '<a class="link" href="http://localhost:3100/forgot-password" target="_blank" rel="noopener">Forgot password?</a>',
      );
      expect(page).toContain("Email me a sign-in link");

      const unverified = await t.request("/widget/connect/sign-in", {
        method: "POST",
        headers: { ...FORM, origin: TEST_ORIGIN },
        body: new URLSearchParams({
          ...fields,
          email: "magic@x.test",
          password: TEST_PASSWORD,
        }).toString(),
      });
      expect(unverified.status).toBe(403);
      expect(await unverified.text()).toContain(
        "Confirm your email address first; we sent you a link.",
      );

      await t.db
        .update(schema.user)
        .set({ emailVerified: true })
        .where(eq(schema.user.id, user?.id ?? ""));
      const magic = await t.request("/widget/connect/magic", {
        method: "POST",
        headers: { ...FORM, origin: TEST_ORIGIN },
        body: new URLSearchParams({ ...fields, email: "magic@x.test" }).toString(),
      });
      expect(magic.status).toBe(200);
      const html = await magic.text();
      expect(html).toContain("Check your email");
      expect(html).toContain(
        `<meta http-equiv="refresh" content="5; url=/widget/connect?${new URLSearchParams({ ...fields, sent: "1" }).toString().replaceAll("&", "&amp;")}">`,
      );
      const mailer = t.mailer as { last(to: string, template: string): unknown };
      await waitFor(() => mailer.last("magic@x.test", "magic-link"));

      // An unknown address gets the same page and no email.
      const unknown = await t.request("/widget/connect/magic", {
        method: "POST",
        headers: { ...FORM, origin: TEST_ORIGIN },
        body: new URLSearchParams({ ...fields, email: "who@x.test" }).toString(),
      });
      expect(await unknown.text()).toContain("Check your email");
      // The refresh target keeps showing the page until this browser has a session.
      const again = await t.request(
        `/widget/connect?${new URLSearchParams({ ...fields, sent: "1" })}`,
      );
      expect(await again.text()).toContain("Check your email");
      const rows = await t.db
        .select()
        .from(schema.widgetSession)
        .where(isNotNull(schema.widgetSession.id));
      expect(rows).toHaveLength(0);
    } finally {
      await t.close();
    }
  });
});
