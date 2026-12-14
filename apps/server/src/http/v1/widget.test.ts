import type { AddressInfo } from "node:net";
import { connect } from "node:net";
import { newId, schema } from "@overmark/db";
import {
  apiErrorSchema,
  type Comment,
  type CommentDetail,
  type InboxCounts,
  type Person,
  type Reply,
  type WidgetConfig,
  type WidgetSession,
} from "@overmark/shared";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TEST_ORIGIN, TEST_RATE_LIMITS } from "../../test/harness";
import { insertInvite } from "../../test/helpers";
import {
  COMMENT_DOMAINS,
  createWorld,
  guestRef,
  joinGuest,
  mentionOf,
  postComment,
  publicKeyOf,
  type SeededComments,
  seedComments,
  setAccess,
  setVisibility,
  userRef,
  type World,
  widgetCall,
} from "../../test/world";
import { databaseReachable } from "../../test-db";
import type { Captcha } from "../captcha";
import type { RateLimits } from "../rate-limit";
import { startServer } from "../server";

// Comments design part B tests 10–17 (public guests, captcha, widget auth, CORS, routes, rate
// limits, body order, end to end), and the brief: every widget endpoint refuses a foreign, a
// look-alike and a missing Origin and a cookie-only request and answers the allowed domain with
// the right CORS headers including preflight; a guest token of one project gets nothing from
// another; a revoked guest and a removed member lose the widget API at once; URL matching.

const reachable = await databaseReachable();
const SHOP = `https://${COMMENT_DOMAINS.P1}`;
const EMAILS = /[a-z0-9._-]+@x\.test/i;

async function json<T>(res: Response): Promise<T> {
  return (await res.json()) as T;
}

const CORS_HEADERS = [
  "access-control-allow-origin",
  "access-control-allow-methods",
  "access-control-allow-headers",
  "access-control-allow-credentials",
  "access-control-max-age",
];

function expectNoCors(res: Response) {
  for (const h of CORS_HEADERS) expect(res.headers.get(h), h).toBeNull();
}

function expectCors(res: Response, origin: string) {
  expect(res.headers.get("access-control-allow-origin")).toBe(origin);
  expect(res.headers.get("vary") ?? "").toMatch(/\bOrigin\b/);
  expect(res.headers.get("access-control-allow-credentials")).toBeNull();
}

/** Every widget route, with a body for writes; ids filled per call. */
function routes(ids: { comment: string; reply: string }) {
  const c = ids.comment;
  return [
    ["GET", "/config", undefined],
    ["POST", "/session", {}],
    ["GET", `/comments?url=${encodeURIComponent(`${SHOP}/a`)}`, undefined],
    ["POST", "/comments", { body: "x", url: `${SHOP}/w` }],
    ["GET", `/comments/${c}`, undefined],
    ["PATCH", `/comments/${c}`, { status: "in_progress" }],
    ["DELETE", `/comments/${c}`, undefined],
    ["POST", `/comments/${c}/replies`, { body: "r" }],
    ["PATCH", `/comments/${c}/replies/${ids.reply}`, { body: "r2" }],
    ["DELETE", `/comments/${c}/replies/${ids.reply}`, undefined],
    ["PUT", `/comments/${c}/follow`, undefined],
    ["DELETE", `/comments/${c}/follow`, undefined],
    ["POST", `/comments/${c}/read`, {}],
    ["GET", "/people", undefined],
    ["GET", "/inbox?list=mine", undefined],
    ["GET", "/inbox/counts", undefined],
  ] as const;
}

describe.skipIf(!reachable)("widget API", () => {
  let w: World;
  let s: SeededComments;
  let pk: { P1: string; P2: string; X1: string };

  beforeAll(async () => {
    w = await createWorld();
    s = await seedComments(w);
    pk = {
      P1: await publicKeyOf(w, w.P1),
      P2: await publicKeyOf(w, w.P2),
      X1: await publicKeyOf(w, w.X1),
    };
    await setVisibility(w, w.P1, "all");
  });
  afterAll(() => w?.t.close());

  const wc = (
    token: string | null,
    method: string,
    path: string,
    body?: unknown,
    origin: string | null = SHOP,
    extra: Record<string, string> = {},
    key = pk.P1,
  ) => widgetCall(w, key, origin, token, method, path, body, extra);

  /** A fresh thread and reply on P1 by the moderator, for destructive routes. */
  const target = async () => {
    const comment = await postComment(w, w.users.mod, w.P1, { body: "t", url: `${SHOP}/t` });
    const r = await json<{ reply: Reply }>(
      await w.call(w.users.mod, "POST", `/comments/${comment}/replies`, { body: "r" }),
    );
    return { comment, reply: r.reply.id };
  };

  describe("test 13: CORS and the Origin check", () => {
    const FOREIGN = [
      "https://evil.test",
      "https://shop.test.evil.test", // look-alike: allowed host as a prefix
      "https://evilshop.test", // look-alike: allowed host as a suffix
      "https://shop.test:8443.evil.test",
      "http://shop.test.", // trailing dot
      "https://xn--shop-test.test",
      "null",
      `${SHOP}/`, // not an origin
      "https://blog.test", // another project's domain
    ];

    it("allowed origin on every route: exactly its own origin back, Vary: Origin, no credentials", async () => {
      for (const [method, path, body] of routes(await target())) {
        const res = await wc(w.guests.p1.token, method, path, body);
        expect(res.status, `${method} ${path}`).toBeLessThan(500);
        expectCors(res, SHOP);
      }
    });

    it.each(FOREIGN)(
      "foreign or look-alike origin %s → 403, no CORS headers, on every route",
      async (origin) => {
        for (const [method, path, body] of routes(await target())) {
          const res = await wc(w.guests.p1.token, method, path, body, origin);
          expect(res.status, `${method} ${path}`).toBe(403);
          expect(apiErrorSchema.parse(await res.json()).error.code).toBe("origin_not_allowed");
          expectNoCors(res);
        }
      },
    );

    it("a missing Origin → 403 on every route; with Sec-Fetch-Site: same-origin it passes", async () => {
      for (const [method, path, body] of routes(await target())) {
        const res = await wc(w.guests.p1.token, method, path, body, null);
        expect(res.status, `${method} ${path}`).toBe(403);
        expectNoCors(res);
      }
      const ok = await wc(w.guests.p1.token, "GET", "/inbox/counts", undefined, null, {
        "sec-fetch-site": "same-origin",
      });
      expect(ok.status).toBe(200);
      expectNoCors(ok);
      const cross = await wc(w.guests.p1.token, "GET", "/inbox/counts", undefined, null, {
        "sec-fetch-site": "cross-site",
      });
      expect(cross.status).toBe(403);
    });

    it("the instance's own origin passes", async () => {
      const res = await wc(w.guests.p1.token, "GET", "/inbox/counts", undefined, TEST_ORIGIN);
      expect(res.status).toBe(200);
      expectCors(res, TEST_ORIGIN);
    });

    it("an allowed origin on another project's key is foreign there", async () => {
      const res = await wc(w.users.rep2.bearer, "GET", "/inbox/counts", undefined, SHOP, {}, pk.P2);
      expect(res.status).toBe(403);
      expectNoCors(res);
    });

    it("preflight: allowed → 204 with methods, headers, max-age; foreign and unknown key → bare 204", async () => {
      const pre = (origin: string | null, key = pk.P1) =>
        widgetCall(w, key, origin, null, "OPTIONS", "/comments", undefined, {
          "access-control-request-method": "POST",
          "access-control-request-headers": "authorization, content-type",
        });
      const ok = await pre(SHOP);
      expect(ok.status).toBe(204);
      expectCors(ok, SHOP);
      expect(ok.headers.get("access-control-allow-methods")).toBe(
        "GET, POST, PUT, PATCH, DELETE, OPTIONS",
      );
      expect(ok.headers.get("access-control-allow-headers")).toBe("Authorization, Content-Type");
      expect(ok.headers.get("access-control-max-age")).toBe("600");
      const bare = [
        await pre("https://evil.test"),
        await pre(null),
        await pre(SHOP, `pk_${"z".repeat(20)}`),
        await pre(SHOP, "not-a-key"),
      ];
      for (const res of bare) {
        expect(res.status).toBe(204);
        expectNoCors(res);
        expect(await res.text()).toBe("");
      }
    });

    it("never * or credentials, also on errors after the check (401, 404, 400)", async () => {
      for (const res of [
        await wc(null, "GET", "/inbox/counts"),
        await wc(w.guests.p1.token, "GET", `/comments/${newId()}`),
        await wc(w.guests.p1.token, "POST", "/comments", { nope: 1 }),
      ]) {
        expect(res.status).toBeGreaterThanOrEqual(400);
        expectCors(res, SHOP);
        expect(res.headers.get("access-control-allow-origin")).not.toBe("*");
      }
    });

    it("an unknown or malformed key → 404 without CORS", async () => {
      for (const key of [`pk_${"q".repeat(20)}`, "pk_short", "abc", `pk_${"a".repeat(65)}`]) {
        const res = await widgetCall(w, key, SHOP, null, "GET", "/config");
        expect(res.status).toBe(404);
        expectNoCors(res);
      }
    });

    it("no CORS headers on the REST comment routes", async () => {
      for (const [method, path, body] of [
        ["GET", `/projects/${w.P1}/comments`, undefined],
        ["GET", `/comments/${s.rep}`, undefined],
        ["GET", "/inbox?list=mine", undefined],
        ["POST", `/comments/${s.rep}/read`, {}],
      ] as const) {
        const res = await w.call(w.guests.p1.token, method, path, body, { origin: SHOP });
        expectNoCors(res);
      }
      const pre = await w.t.request(`/api/v1/projects/${w.P1}/comments`, {
        method: "OPTIONS",
        headers: { origin: SHOP, "access-control-request-method": "POST" },
      });
      expectNoCors(pre);
    });
  });

  describe("test 12: widget auth", () => {
    it("a session cookie alone → 401 on every route but /config", async () => {
      for (const [method, path, body] of routes(await target())) {
        const res = await wc(null, method, path, body, SHOP, { cookie: w.users.mod.cookie });
        if (path === "/config") expect(res.status).toBe(200);
        else expect(res.status, `${method} ${path}`).toBe(401);
      }
    });

    it("a cookie next to a guest token does not change who is asking, and needs no CSRF Origin", async () => {
      const res = await wc(w.guests.p1.token, "POST", "/session", {}, SHOP, {
        cookie: w.users.owner.cookie,
      });
      expect(res.status).toBe(200);
      expect((await json<WidgetSession>(res)).actor.id).toBe(w.guests.p1.id);
    });

    it("an API key → 403 on every authenticated route", async () => {
      for (const key of [w.keys.rw, w.keys.ro]) {
        for (const [method, path, body] of routes(await target())) {
          if (path === "/config") continue;
          const res = await wc(key, method, path, body);
          expect(res.status, `${method} ${path}`).toBe(403);
        }
        const x = await wc(null, "GET", "/people", undefined, SHOP, { "x-api-key": key });
        expect(x.status).toBe(403);
      }
    });

    it("a guest token of another project → 401 on every route; nothing of P1 leaks", async () => {
      for (const token of [w.guests.p2.token, w.guests.x1.token]) {
        for (const [method, path, body] of routes(await target())) {
          if (path === "/config") continue;
          const res = await wc(token, method, path, body);
          expect(res.status, `${method} ${path}`).toBe(401);
          expect(await res.text()).not.toContain("Gina");
        }
      }
      // And a P1 guest on the P2 key (from P2's domain): 401 too.
      await w.t.db
        .update(schema.project)
        .set({ allowedDomains: [COMMENT_DOMAINS.P2] })
        .where(eq(schema.project.id, w.P2));
      const res = await widgetCall(
        w,
        pk.P2,
        `https://${COMMENT_DOMAINS.P2}`,
        w.guests.p1.token,
        "GET",
        `/comments/${s.p2}`,
      );
      expect(res.status).toBe(401);
    });

    it("a user without a role on the project → 403; anonymous → 401", async () => {
      for (const u of [w.users.stranger, w.users.rep2, w.users.xowner]) {
        const res = await wc(u.bearer, "GET", "/inbox/counts");
        expect(res.status).toBe(403);
      }
      expect((await wc(null, "POST", "/session", {})).status).toBe(401);
      expect((await wc(null, "GET", "/people")).status).toBe(401);
    });

    it("signed bearer and guest token work; /session {} identifies the holder", async () => {
      const user = await json<WidgetSession>(await wc(w.users.mod.bearer, "POST", "/session", {}));
      expect(user).toEqual({
        actor: { type: "user", id: w.users.mod.userId, name: "Moderator", role: "moderator" },
        token: null,
        project: { id: w.P1, name: "Shop" },
        can: { comment: true, moderate: true, seeAll: true, mention: true },
        expiresAt: null,
      });
      const guest = await json<WidgetSession>(await wc(w.guests.p1.token, "POST", "/session", {}));
      expect(guest.expiresAt).toBeNull();
      expect(guest.actor).toEqual({
        type: "guest",
        id: w.guests.p1.id,
        name: "Gina",
        role: "reporter",
      });
      expect(guest.can.moderate).toBe(false);
      expect(JSON.stringify(user) + JSON.stringify(guest)).not.toMatch(EMAILS);
    });

    it("an invalid guest token → 401", async () => {
      expect((await wc("omg_nonsense", "GET", "/people")).status).toBe(401);
    });
  });

  describe("brief: revoked guests and removed members lose the widget API at once", () => {
    it("revoking a guest: 401 on the next request, reads and writes", async () => {
      const g = await joinGuest(w, w.P1, w.O1, "Short Lived");
      const id = await postComment(w, g.token, w.P1, { body: "mine", url: `${SHOP}/g` });
      expect((await wc(g.token, "GET", `/comments/${id}`)).status).toBe(200);
      await w.call(w.users.padmin, "DELETE", `/projects/${w.P1}/guests/${g.id}`);
      for (const [method, path, body] of routes({ comment: id, reply: newId() })) {
        if (path === "/config") continue;
        expect((await wc(g.token, method, path, body)).status, `${method} ${path}`).toBe(401);
      }
    });

    it("removing a member: 403 on the next request", async () => {
      const u = await w.t.user(`wm-${newId()}@x.test`, "Widget Member");
      await w.t.db
        .insert(schema.projectMember)
        .values({ projectId: w.P1, userId: u.userId, role: "moderator" });
      const id = await postComment(w, u, w.P1, { body: "mine", url: `${SHOP}/m` });
      expect((await wc(u.bearer, "GET", `/comments/${id}`)).status).toBe(200);
      await w.call(w.users.padmin, "DELETE", `/projects/${w.P1}/members/${u.userId}`);
      for (const [method, path, body] of routes({ comment: id, reply: newId() })) {
        if (path === "/config") continue;
        expect((await wc(u.bearer, method, path, body)).status, `${method} ${path}`).toBe(403);
      }
    });
  });

  describe("test 14: widget routes", () => {
    it("every route once per allowed actor (guest, reporter, moderator)", async () => {
      for (const [token, mod] of [
        [w.guests.p1.token, false],
        [w.users.rep.bearer, false],
        [w.users.mod.bearer, true],
      ] as const) {
        const created = await wc(token, "POST", "/comments", {
          body: "from the widget",
          url: `${SHOP}/route?x=1`,
          anchor: { selector: "#a", xpath: "/a", textSnippet: "A", offsetX: 0.1, offsetY: 0.2 },
          viewport: { w: 100, h: 100, dpr: 1, scrollX: 0, scrollY: 0 },
        });
        expect(created.status).toBe(201);
        const { comment } = await json<{ comment: CommentDetail }>(created);
        expect(comment.following).toBe(true);
        expect(comment.unread).toBe(false);
        const id = comment.id;
        expect(
          (await wc(token, "GET", `/comments?url=${encodeURIComponent(`${SHOP}/route`)}`)).status,
        ).toBe(200);
        expect((await wc(token, "GET", `/comments/${id}`)).status).toBe(200);
        expect((await wc(token, "PATCH", `/comments/${id}`, { status: "resolved" })).status).toBe(
          200,
        );
        const r = await wc(token, "POST", `/comments/${id}/replies`, { body: "reply" });
        expect(r.status).toBe(201);
        const reply = (await json<{ reply: Reply }>(r)).reply.id;
        expect(
          (await wc(token, "PATCH", `/comments/${id}/replies/${reply}`, { body: "e" })).status,
        ).toBe(200);
        expect((await wc(token, "DELETE", `/comments/${id}/follow`)).status).toBe(200);
        expect((await wc(token, "PUT", `/comments/${id}/follow`)).status).toBe(200);
        expect((await wc(token, "POST", `/comments/${id}/read`, {})).status).toBe(200);
        expect((await wc(token, "GET", "/people")).status).toBe(200);
        expect((await wc(token, "GET", "/inbox?list=mine")).status).toBe(200);
        expect((await wc(token, "GET", "/inbox/counts")).status).toBe(200);
        expect((await wc(token, "DELETE", `/comments/${id}/replies/${reply}`)).status).toBe(204);
        expect((await wc(token, "DELETE", `/comments/${id}`)).status).toBe(204);
        // Someone else's thread: only the moderator manages it.
        const t = await target();
        expect((await wc(token, "PATCH", `/comments/${t.comment}`, { body: "x" })).status).toBe(
          mod ? 200 : 403,
        );
      }
    });

    it("a thread id of another project under this key → 404, for the owner too", async () => {
      for (const id of [s.p2, s.x1]) {
        for (const [method, path, body] of routes({ comment: id, reply: newId() })) {
          if (!path.includes(id)) continue;
          const res = await wc(w.users.owner.bearer, method, path, body);
          expect(res.status, `${method} ${path}`).toBe(404);
        }
      }
      expect(
        (await wc(w.users.owner.bearer, "GET", `/inbox?list=mine&projectId=${w.P2}`)).status,
      ).toBe(400);
    });

    it("creating with a url of another allowed domain than Origin → 400; the instance's own origin may post any allowed domain", async () => {
      await w.t.db
        .update(schema.project)
        .set({ allowedDomains: [COMMENT_DOMAINS.P1, "staging.shop.test"] })
        .where(eq(schema.project.id, w.P1));
      const res = await wc(w.guests.p1.token, "POST", "/comments", {
        body: "x",
        url: "https://staging.shop.test/a",
      });
      expect(res.status).toBe(400);
      const http = await wc(w.guests.p1.token, "POST", "/comments", {
        body: "x",
        url: "http://shop.test/a",
      });
      expect(http.status).toBe(400);
      const own = await wc(
        w.guests.p1.token,
        "POST",
        "/comments",
        { body: "x", url: "https://staging.shop.test/a" },
        TEST_ORIGIN,
      );
      expect(own.status).toBe(201);
      const notAllowed = await wc(
        w.guests.p1.token,
        "POST",
        "/comments",
        { body: "x", url: "https://evil.test/a" },
        TEST_ORIGIN,
      );
      expect(notAllowed.status).toBe(400);
      await w.t.db
        .update(schema.project)
        .set({ allowedDomains: [COMMENT_DOMAINS.P1] })
        .where(eq(schema.project.id, w.P1));
    });

    it("/config contains no domains, keys or emails, and caches for 60 s", async () => {
      const res = await wc(null, "GET", "/config");
      expect(res.status).toBe(200);
      expect(res.headers.get("cache-control")).toBe("public, max-age=60");
      const text = await res.text();
      expect(text).not.toContain(COMMENT_DOMAINS.P1);
      expect(text).not.toContain(pk.P1);
      expect(text).not.toMatch(EMAILS);
      expect(text).not.toMatch(/omk_|omg_|pk_/);
      const body = JSON.parse(text) as WidgetConfig;
      expect(body.project).toEqual({ id: w.P1, name: "Shop" });
      expect(body.settings.access).toEqual({ whoCanComment: "invited" });
      expect(body.settings.captcha).toEqual({ required: false, provider: null, siteKey: null });
      expect(body.branding.brandName).toBe("Overmark");
    });

    it("projectId is refused on the widget inbox; unknown widget routes 404", async () => {
      expect((await wc(w.guests.p1.token, "GET", `/inbox/counts?projectId=${w.P1}`)).status).toBe(
        400,
      );
      expect((await wc(w.guests.p1.token, "GET", "/nope")).status).toBe(404);
      expect((await wc(w.guests.p1.token, "GET", "/comments")).status).toBe(400); // url required
    });
  });

  describe("brief: URL matching", () => {
    let ids: Record<string, string>;
    beforeAll(async () => {
      await w.t.db
        .update(schema.project)
        .set({ allowedDomains: [COMMENT_DOMAINS.P1, "staging.shop.test"] })
        .where(eq(schema.project.id, w.P1));
      const make = async (url: string) =>
        (
          await json<{ comment: Comment }>(
            await wc(
              w.users.mod.bearer,
              "POST",
              "/comments",
              { body: url, url },
              new URL(url).origin,
            ),
          )
        ).comment.id;
      ids = {
        plain: await make(`${SHOP}/match/page`),
        query5: await make(`${SHOP}/match/page?id=5&utm_source=x`),
        query6: await make(`${SHOP}/match/page?id=6`),
        slash: await make(`${SHOP}/match/page/#section`),
        staging: await make("https://staging.shop.test/match/page"),
        upper: await make(`${SHOP}/match/Page`),
        other: await make(`${SHOP}/match/other`),
        hash: await make(`${SHOP}/match/app#/route/a/`),
      };
    });
    afterAll(() =>
      w.t.db
        .update(schema.project)
        .set({ allowedDomains: [COMMENT_DOMAINS.P1] })
        .where(eq(schema.project.id, w.P1)),
    );

    const lookup = async (url: string, match = "") => {
      const res = await wc(
        w.users.mod.bearer,
        "GET",
        `/comments?url=${encodeURIComponent(url)}${match}&limit=100`,
      );
      expect(res.status).toBe(200);
      return (await json<{ items: Comment[] }>(res)).items;
    };

    it("path match: query string, fragment, trailing slash and host are ignored; case is not", async () => {
      const samePage = [ids.plain, ids.query5, ids.query6, ids.slash, ids.staging].sort();
      for (const url of [
        `${SHOP}/match/page`,
        `${SHOP}/match/page/`,
        `${SHOP}/match/page?id=5`,
        `${SHOP}/match/page#top`,
        "https://staging.shop.test/match/page",
        "https://anything.example/match/page?utm_campaign=y",
      ]) {
        expect((await lookup(url)).map((c) => c.id).sort(), url).toEqual(samePage);
      }
      expect((await lookup(`${SHOP}/match/Page`)).map((c) => c.id)).toEqual([ids.upper]);
      expect((await lookup(`${SHOP}/match/app#/route/a`)).map((c) => c.id)).toEqual([ids.hash]);
      expect((await lookup(`${SHOP}/match/app`)).map((c) => c.id)).toEqual([]);
    });

    it("exactPage marks query equality; match=exact keeps only those; tracking params ignored", async () => {
      const items = await lookup(`${SHOP}/match/page?utm_medium=z&id=5`);
      const exact = items.filter((c) => c.exactPage).map((c) => c.id);
      expect(exact).toEqual([ids.query5]);
      expect((await lookup(`${SHOP}/match/page?id=5`, "&match=exact")).map((c) => c.id)).toEqual([
        ids.query5,
      ]);
      const noQuery = (await lookup(`${SHOP}/match/page`, "&match=exact")).map((c) => c.id).sort();
      expect(noQuery).toEqual([ids.plain, ids.slash, ids.staging].sort());
      const staging = items.find((c) => c.id === ids.staging);
      expect(staging?.urlOrigin).toBe("https://staging.shop.test");
    });

    it("an invalid url → 400", async () => {
      for (const url of ["javascript:alert(1)", "notaurl", "https://u:p@shop.test/a"]) {
        const res = await wc(w.users.mod.bearer, "GET", `/comments?url=${encodeURIComponent(url)}`);
        expect(res.status, url).toBe(400);
      }
    });
  });
});

describe.skipIf(!reachable)("public guests and captcha (tests 10, 11)", () => {
  let w: World;
  let pk: string;
  let verified: { token: string | undefined; ip: string | null; projectId: string }[];
  let captchaAnswer = true;
  const captcha: Captcha = {
    provider: "test",
    siteKey: "site-key",
    async verify(input) {
      verified.push(input);
      return captchaAnswer;
    },
  };

  beforeAll(async () => {
    w = await createWorld();
    await seedComments(w);
    pk = await publicKeyOf(w, w.P1);
    verified = [];
  });
  afterAll(() => w?.t.close());

  const wc = (token: string | null, method: string, path: string, body?: unknown, extra = {}) =>
    widgetCall(w, pk, SHOP, token, method, path, body, extra);

  const join = async (name: string) => {
    const res = await wc(null, "POST", "/session", { name });
    expect(res.status).toBe(201);
    return json<WidgetSession>(res);
  };

  it("on an invited project /session with a name → 403", async () => {
    await setAccess(w, w.P1, { whoCanComment: "invited" });
    const res = await wc(null, "POST", "/session", { name: "Pat" });
    expect(res.status).toBe(403);
    expect(apiErrorSchema.parse(await res.json()).error.code).toBe("forbidden");
  });

  it("on an anyone project: creates a self_registered guest with no invite and no audit row", async () => {
    await setAccess(w, w.P1, { whoCanComment: "anyone" });
    const before = await w.t.db.select().from(schema.auditLog);
    const session = await join("Pat Public");
    expect(session.token).toMatch(/^omg_/);
    expect(session.actor).toMatchObject({ type: "guest", name: "Pat Public", role: "reporter" });
    expect(session.can).toEqual({ comment: true, moderate: false, seeAll: false, mention: false });
    const [row] = await w.t.db
      .select()
      .from(schema.projectGuest)
      .where(eq(schema.projectGuest.id, session.actor.id));
    expect(row).toMatchObject({ selfRegistered: true, inviteId: null, projectId: w.P1 });
    expect((await w.t.db.select().from(schema.auditLog)).length).toBe(before.length);
  });

  it("sending a bearer with a name is refused", async () => {
    const res = await wc(w.guests.p1.token, "POST", "/session", { name: "Again" });
    expect(res.status).toBe(400);
  });

  it("a public guest's comment is visible to staff and, in own mode, not to another public guest", async () => {
    await setAccess(w, w.P1, { whoCanComment: "anyone" });
    await setVisibility(w, w.P1, null); // anyone → own by default
    const a = await join("Visitor A");
    const b = await join("Visitor B");
    const created = await wc(a.token, "POST", "/comments", { body: "public", url: `${SHOP}/pub` });
    expect(created.status).toBe(201);
    const id = (await json<{ comment: Comment }>(created)).comment.id;
    expect((await w.call(w.users.mod, "GET", `/comments/${id}`)).status).toBe(200);
    expect((await wc(b.token, "GET", `/comments/${id}`)).status).toBe(404);
    const list = await json<{ items: Comment[] }>(
      await wc(b.token, "GET", `/comments?url=${encodeURIComponent(`${SHOP}/pub`)}`),
    );
    expect(list.items).toEqual([]);
    // Public guests see nobody and cannot mention.
    expect((await json<{ people: Person[] }>(await wc(a.token, "GET", "/people"))).people).toEqual(
      [],
    );
    const m = await wc(a.token, "POST", "/comments", {
      body: `hey ${mentionOf(userRef(w.users.mod))}`,
      url: `${SHOP}/pub`,
    });
    expect(m.status).toBe(400);
    // And are never listed for anyone.
    const staffPeople = await json<{ people: Person[] }>(
      await w.call(w.users.mod, "GET", `/projects/${w.P1}/people`),
    );
    expect(staffPeople.people.map((p) => p.id)).not.toContain(a.actor.id);
  });

  it("switching to invited makes the token 401 on every route; switching back restores it", async () => {
    await setAccess(w, w.P1, { whoCanComment: "anyone" });
    const g = await join("Switchy");
    const id = (
      await json<{ comment: Comment }>(
        await wc(g.token, "POST", "/comments", { body: "mine", url: `${SHOP}/sw` }),
      )
    ).comment.id;
    await setAccess(w, w.P1, { whoCanComment: "invited" });
    for (const [method, path, body] of routes({ comment: id, reply: newId() })) {
      if (path === "/config") continue;
      expect((await wc(g.token, method, path, body)).status, `${method} ${path}`).toBe(401);
    }
    // REST too.
    expect((await w.call(g.token, "GET", `/comments/${id}`)).status).toBe(401);
    await setAccess(w, w.P1, { whoCanComment: "anyone" });
    expect((await wc(g.token, "GET", `/comments/${id}`)).status).toBe(200);
    // Invited guests are unaffected by the switch.
    await setAccess(w, w.P1, { whoCanComment: "invited" });
    expect((await wc(w.guests.p1.token, "GET", "/inbox/counts")).status).toBe(200);
  });

  it("inside an open write: recheck refuses a public guest after the switch", async () => {
    await setAccess(w, w.P1, { whoCanComment: "anyone" });
    const g = await join("Racer");
    const id = (
      await json<{ comment: Comment }>(
        await wc(g.token, "POST", "/comments", { body: "race", url: `${SHOP}/race` }),
      )
    ).comment.id;
    const { resolveActor } = await import("../../auth/actor");
    const { callerFor } = await import("../../permissions/authorize");
    const comments = await import("../../services/comments/comments");
    const { serviceDeps } = await import("../../test/helpers");
    const resolved = await resolveActor(w.t, new Headers({ authorization: `Bearer ${g.token}` }));
    const caller = callerFor(
      { actor: resolved.actor, label: resolved.label, ip: null },
      { allowed: true, via: "guest", role: "reporter" },
      w.t.config.billing,
    );
    await setAccess(w, w.P1, { whoCanComment: "invited" });
    await expect(
      comments.update(
        serviceDeps(w.t),
        caller,
        { projectId: w.P1, commentId: id },
        { body: "late" },
      ),
    ).rejects.toMatchObject({ code: "unauthenticated" });
  });

  describe("test 11: captcha", () => {
    it("captcha on with noCaptcha → 403 captcha_required", async () => {
      await setAccess(w, w.P1, { whoCanComment: "anyone", captcha: true });
      const res = await wc(null, "POST", "/session", { name: "Bot?", captchaToken: "anything" });
      expect(res.status).toBe(403);
      expect(apiErrorSchema.parse(await res.json()).error.code).toBe("captcha_required");
      const cfg = await json<WidgetConfig>(await wc(null, "GET", "/config"));
      expect(cfg.settings.captcha).toEqual({ required: true, provider: null, siteKey: null });
    });

    it("an injected verifier returning true → 201; it receives token, address and project", async () => {
      const t2 = w.t.rebuild({ captcha, env: { TRUSTED_PROXY_HOPS: "1" } });
      const w2 = { t: t2 };
      verified = [];
      captchaAnswer = true;
      const ok = await widgetCall(
        w2,
        pk,
        SHOP,
        null,
        "POST",
        "/session",
        {
          name: "Human",
          captchaToken: "tok-1",
        },
        { "x-forwarded-for": "198.51.100.9" },
      );
      expect(ok.status).toBe(201);
      expect(verified).toEqual([{ token: "tok-1", ip: "198.51.100.9", projectId: w.P1 }]);
      captchaAnswer = false;
      const no = await widgetCall(w2, pk, SHOP, null, "POST", "/session", { name: "Bot" });
      expect(no.status).toBe(403);
      const cfg = await json<WidgetConfig>(await widgetCall(w2, pk, SHOP, null, "GET", "/config"));
      expect(cfg.settings.captcha).toEqual({
        required: true,
        provider: "test",
        siteKey: "site-key",
      });
      // Captcha off: not called.
      await setAccess(w, w.P1, { captcha: false });
      verified = [];
      expect(
        (await widgetCall(w2, pk, SHOP, null, "POST", "/session", { name: "Free" })).status,
      ).toBe(201);
      expect(verified).toEqual([]);
    });
  });

  it("joins through an invite link on the widget; an invite of another project → 404", async () => {
    await setAccess(w, w.P1, { whoCanComment: "invited" });
    const token = await insertInvite(w.t.db, {
      organizationId: w.O1,
      projectId: w.P1,
      role: "reporter",
    });
    const res = await wc(null, "POST", "/session", { inviteToken: token, name: "Linked" });
    expect(res.status).toBe(201);
    const session = await json<WidgetSession>(res);
    expect(session.token).toMatch(/^omg_/);
    expect(session.can.mention).toBe(true);
    const other = await insertInvite(w.t.db, {
      organizationId: w.O1,
      projectId: w.P2,
      role: "reporter",
    });
    const bad = await wc(null, "POST", "/session", { inviteToken: other, name: "Wrong" });
    expect(bad.status).toBe(404);
  });
});

describe.skipIf(!reachable)("test 15: widget and comment rate limits", () => {
  const limits = (over: Partial<RateLimits>): RateLimits => ({ ...TEST_RATE_LIMITS, ...over });
  let w: World;
  let pk: string;

  beforeAll(async () => {
    w = await createWorld();
    await seedComments(w);
    pk = await publicKeyOf(w, w.P1);
    await setVisibility(w, w.P1, "all");
  });
  afterAll(() => w?.t.close());

  const expect429 = async (res: Response) => {
    expect(res.status).toBe(429);
    expect(Number(res.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(apiErrorSchema.parse(await res.json()).error.code).toBe("rate_limited");
  };

  it("widgetIp counts every request including preflight and /config", async () => {
    const t = w.t.rebuild({ rateLimits: limits({ widgetIp: { max: 3, windowMs: 60_000 } }) });
    const x = { t };
    await widgetCall(x, pk, SHOP, null, "OPTIONS", "/comments");
    await widgetCall(x, pk, SHOP, null, "GET", "/config");
    await widgetCall(x, pk, SHOP, w.guests.p1.token, "GET", "/inbox/counts");
    const res = await widgetCall(x, pk, SHOP, null, "GET", "/config");
    await expect429(res);
    expectCors(res, SHOP);
  });

  it("widgetWriteIp counts writes only", async () => {
    const t = w.t.rebuild({ rateLimits: limits({ widgetWriteIp: { max: 2, windowMs: 60_000 } }) });
    const x = { t };
    for (let i = 0; i < 5; i++) {
      expect(
        (await widgetCall(x, pk, SHOP, w.guests.p1.token, "GET", "/inbox/counts")).status,
      ).toBe(200);
    }
    const id = await postComment(w, w.users.mod, w.P1, { body: "w", url: `${SHOP}/w` });
    expect(
      (await widgetCall(x, pk, SHOP, w.guests.p1.token, "PUT", `/comments/${id}/follow`)).status,
    ).toBe(200);
    expect(
      (await widgetCall(x, pk, SHOP, w.guests.p1.token, "DELETE", `/comments/${id}/follow`)).status,
    ).toBe(200);
    await expect429(
      await widgetCall(x, pk, SHOP, w.guests.p1.token, "PUT", `/comments/${id}/follow`),
    );
  });

  it("widgetSessionIp and widgetGuestsProject limit public guests", async () => {
    await setAccess(w, w.P1, { whoCanComment: "anyone" });
    const t = w.t.rebuild({
      rateLimits: limits({ widgetSessionIp: { max: 2, windowMs: 60_000 } }),
    });
    for (let i = 0; i < 2; i++) {
      expect(
        (await widgetCall({ t }, pk, SHOP, null, "POST", "/session", { name: `v${i}` })).status,
      ).toBe(201);
    }
    await expect429(await widgetCall({ t }, pk, SHOP, null, "POST", "/session", { name: "v3" }));
    // `{}` with a bearer creates nobody and is not counted.
    expect(
      (await widgetCall({ t }, pk, SHOP, w.guests.p1.token, "POST", "/session", {})).status,
    ).toBe(200);

    const t2 = w.t.rebuild({
      rateLimits: limits({ widgetGuestsProject: { max: 1, windowMs: 60_000 } }),
      env: { TRUSTED_PROXY_HOPS: "1" },
    });
    const from = (ip: string) => ({ "x-forwarded-for": ip });
    expect(
      (
        await widgetCall(
          { t: t2 },
          pk,
          SHOP,
          null,
          "POST",
          "/session",
          { name: "a" },
          from("198.51.100.1"),
        )
      ).status,
    ).toBe(201);
    await expect429(
      await widgetCall(
        { t: t2 },
        pk,
        SHOP,
        null,
        "POST",
        "/session",
        { name: "b" },
        from("198.51.100.2"),
      ),
    );
    await setAccess(w, w.P1, { whoCanComment: "invited" });
  });

  it("publicWritesProject limits public guests' comments and replies, not members or invited guests", async () => {
    await setAccess(w, w.P1, { whoCanComment: "anyone" });
    const t = w.t.rebuild({
      rateLimits: limits({ publicWritesProject: { max: 2, windowMs: 60_000 } }),
      env: { TRUSTED_PROXY_HOPS: "1" },
    });
    const x = { t };
    const a = await json<WidgetSession>(
      await widgetCall(x, pk, SHOP, null, "POST", "/session", { name: "pa" }),
    );
    const b = await json<WidgetSession>(
      await widgetCall(x, pk, SHOP, null, "POST", "/session", { name: "pb" }),
    );
    const c1 = await widgetCall(x, pk, SHOP, a.token, "POST", "/comments", {
      body: "1",
      url: `${SHOP}/p`,
    });
    expect(c1.status).toBe(201);
    const id = (await json<{ comment: Comment }>(c1)).comment.id;
    expect(
      (await widgetCall(x, pk, SHOP, a.token, "POST", `/comments/${id}/replies`, { body: "2" }))
        .status,
    ).toBe(201);
    await expect429(
      await widgetCall(x, pk, SHOP, b.token, "POST", "/comments", { body: "3", url: `${SHOP}/p` }),
    );
    // Members and invited guests are not affected.
    expect(
      (
        await widgetCall(x, pk, SHOP, w.users.mod.bearer, "POST", "/comments", {
          body: "m",
          url: `${SHOP}/p`,
        })
      ).status,
    ).toBe(201);
    expect(
      (
        await widgetCall(x, pk, SHOP, w.guests.p1.token, "POST", "/comments", {
          body: "g",
          url: `${SHOP}/p`,
        })
      ).status,
    ).toBe(201);
    await setAccess(w, w.P1, { whoCanComment: "invited" });
  });

  it("commentWrite and commentRead per principal, REST and widget alike", async () => {
    const t = w.t.rebuild({
      rateLimits: limits({
        commentWrite: { max: 2, windowMs: 60_000 },
        commentRead: { max: 2, windowMs: 60_000 },
      }),
    });
    const x = { t };
    const id = await postComment(w, w.users.mod, w.P1, { body: "rl", url: `${SHOP}/rl` });
    expect(
      (await widgetCall(x, pk, SHOP, w.guests.p1.token, "GET", `/comments/${id}`)).status,
    ).toBe(200);
    expect((await widgetCall(x, pk, SHOP, w.guests.p1.token, "GET", "/inbox/counts")).status).toBe(
      200,
    );
    await expect429(await widgetCall(x, pk, SHOP, w.guests.p1.token, "GET", "/inbox?list=mine"));
    expect(
      (await widgetCall(x, pk, SHOP, w.guests.p1.token, "PUT", `/comments/${id}/follow`)).status,
    ).toBe(200);
    expect(
      (await widgetCall(x, pk, SHOP, w.guests.p1.token, "POST", `/comments/${id}/read`, {})).status,
    ).toBe(200);
    await expect429(
      await widgetCall(x, pk, SHOP, w.guests.p1.token, "DELETE", `/comments/${id}/follow`),
    );
    // Another principal has its own bucket.
    expect((await widgetCall(x, pk, SHOP, w.users.rep.bearer, "GET", "/inbox/counts")).status).toBe(
      200,
    );
  });

  it("mention counts only newly mentioned people (cost = how many)", async () => {
    const t = w.t.rebuild({ rateLimits: limits({ mention: { max: 3, windowMs: 60_000 } }) });
    const call = (body: unknown, method = "POST", path = `/projects/${w.P1}/comments`) =>
      t.request(`/api/v1${path}`, {
        method,
        headers: {
          authorization: `Bearer ${w.users.mod.bearer}`,
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
      });
    const two = `${mentionOf(userRef(w.users.rep))} ${mentionOf(userRef(w.users.padmin))}`;
    const res = await call({ body: two, url: `${SHOP}/men` });
    expect(res.status).toBe(201);
    const id = (await json<{ comment: Comment }>(res)).comment.id;
    // Same people again in an edit: nobody new, free.
    for (let i = 0; i < 3; i++) {
      expect((await call({ body: `${two} ${i}` }, "PATCH", `/comments/${id}`)).status).toBe(200);
    }
    // One new person: total 3, fine. Then another: over.
    expect(
      (
        await call(
          { body: `${two} ${mentionOf(guestRef(w.guests.p1))}` },
          "PATCH",
          `/comments/${id}`,
        )
      ).status,
    ).toBe(200);
    await expect429(
      await call({ body: `x ${mentionOf(userRef(w.users.owner))}`, url: `${SHOP}/men` }),
    );
    // The refused write left nothing.
    const rows = await w.t.db
      .select()
      .from(schema.mention)
      .where(eq(schema.mention.personId, w.users.owner.userId));
    expect(rows).toEqual([]);
  });

  it("commentSearch on the REST list", async () => {
    const t = w.t.rebuild({ rateLimits: limits({ commentSearch: { max: 1, windowMs: 60_000 } }) });
    const q = () =>
      t.request(`/api/v1/projects/${w.P1}/comments?q=thread`, {
        headers: { authorization: `Bearer ${w.users.mod.bearer}` },
      });
    expect((await q()).status).toBe(200);
    await expect429(await q());
  });
});

describe.skipIf(!reachable)("test 16: body first on widget writes", () => {
  let w: World;
  let pk: string;
  let port: number;
  let server: ReturnType<typeof startServer>;

  beforeAll(async () => {
    w = await createWorld();
    await seedComments(w);
    pk = await publicKeyOf(w, w.P1);
    await setVisibility(w, w.P1, "all");
    server = startServer(w.t.app.fetch, 0, () => {});
    await new Promise<void>((resolve) => server.once("listening", () => resolve()));
    port = (server.address() as AddressInfo).port;
  });
  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await w?.t.close();
  });

  function parked(method: string, path: string, headers: Record<string, string>, body: string) {
    const socket = connect(port, "127.0.0.1");
    let response = "";
    const done = new Promise<number>((resolve, reject) => {
      socket.on("data", (chunk) => {
        response += chunk.toString("utf8");
      });
      socket.on("error", reject);
      socket.on("close", () => resolve(Number(/^HTTP\/1\.1 (\d{3})/.exec(response)?.[1] ?? 0)));
    });
    const head = [
      `${method} ${path} HTTP/1.1`,
      `Host: ${new URL(TEST_ORIGIN).host}`,
      `Content-Length: ${Buffer.byteLength(body)}`,
      "Connection: close",
      ...Object.entries(headers).map(([k, v]) => `${k}: ${v}`),
      "",
      "",
    ].join("\r\n");
    const opened = new Promise<void>((resolve) => socket.once("connect", () => resolve()));
    return {
      async sendHead() {
        await opened;
        socket.write(head);
        await new Promise((resolve) => setTimeout(resolve, 150));
      },
      sendBody: () => socket.write(body),
      done,
    };
  }

  it("a widget write parked before its body and sent after the member's removal → refused, nothing changed", async () => {
    const u = await w.t.user(`park-${newId()}@x.test`, "Parked");
    await w.t.db
      .insert(schema.projectMember)
      .values({ projectId: w.P1, userId: u.userId, role: "moderator" });
    const id = await postComment(w, w.users.rep, w.P1, { body: "target", url: `${SHOP}/park` });
    const headers = {
      Authorization: `Bearer ${u.bearer}`,
      Origin: SHOP,
      "Content-Type": "application/json",
    };
    const patch = parked(
      "PATCH",
      `/api/v1/w/${pk}/comments/${id}`,
      headers,
      JSON.stringify({ status: "resolved" }),
    );
    const reply = parked(
      "POST",
      `/api/v1/w/${pk}/comments/${id}/replies`,
      headers,
      JSON.stringify({ body: "late" }),
    );
    await Promise.all([patch.sendHead(), reply.sendHead()]);
    expect(
      (await w.call(w.users.padmin, "DELETE", `/projects/${w.P1}/members/${u.userId}`)).status,
    ).toBe(200);
    patch.sendBody();
    reply.sendBody();
    // The actor is resolved after the body: no role on P1 any more → 403 at the widget gate.
    expect(await patch.done).toBe(403);
    expect(await reply.done).toBe(403);
    const [row] = await w.t.db.select().from(schema.comment).where(eq(schema.comment.id, id));
    expect(row).toMatchObject({ status: "open", replyCount: 0 });
  });

  it("a parked widget write by a guest revoked meanwhile → 401", async () => {
    const g = await joinGuest(w, w.P1, w.O1, "Parked Guest");
    const id = await postComment(w, g.token, w.P1, { body: "mine", url: `${SHOP}/pg` });
    const p = parked(
      "PATCH",
      `/api/v1/w/${pk}/comments/${id}`,
      { Authorization: `Bearer ${g.token}`, Origin: SHOP, "Content-Type": "application/json" },
      JSON.stringify({ body: "late" }),
    );
    await p.sendHead();
    await w.call(w.users.padmin, "DELETE", `/projects/${w.P1}/guests/${g.id}`);
    p.sendBody();
    expect(await p.done).toBe(401);
  });
});

describe.skipIf(!reachable)("test 17: end to end", () => {
  it("public guest → moderator mention → inboxes → key reply and resolve, events in order", async () => {
    const w = await createWorld();
    try {
      await seedComments(w);
      const pk = await publicKeyOf(w, w.P1);
      await setAccess(w, w.P1, { whoCanComment: "anyone" });
      const { recordEvents } = await import("../../test/world");
      const events = recordEvents(w);
      const wc = (token: string | null, method: string, path: string, body?: unknown) =>
        widgetCall(w, pk, SHOP, token, method, path, body);

      const session = await json<WidgetSession>(
        await wc(null, "POST", "/session", { name: "Visitor" }),
      );
      const created = await wc(session.token, "POST", "/comments", {
        body: "The button is broken",
        url: `${SHOP}/checkout?step=2`,
      });
      expect(created.status).toBe(201);
      const id = (await json<{ comment: Comment }>(created)).comment.id;

      const list = await json<{ items: Comment[] }>(
        await w.call(w.users.mod, "GET", `/projects/${w.P1}/comments`),
      );
      expect(list.items.map((c) => c.id)).toContain(id);
      const reply = await w.call(w.users.mod, "POST", `/comments/${id}/replies`, {
        body: `Thanks! ${mentionOf(userRef(w.users.rep))} can you check?`,
      });
      expect(reply.status).toBe(201);

      const guestMine = await json<{ items: Comment[] }>(
        await wc(session.token, "GET", "/inbox?list=mine"),
      );
      expect(guestMine.items.map((c) => [c.id, c.unread])).toEqual([[id, true]]);
      const repMentions = await json<{ items: Comment[] }>(
        await w.call(w.users.rep, "GET", "/inbox?list=mentions"),
      );
      expect(repMentions.items.map((c) => [c.id, c.unread])).toEqual([[id, true]]);
      expect((await json<InboxCounts>(await wc(session.token, "GET", "/inbox/counts"))).mine).toBe(
        1,
      );

      await w.call(w.keys.rw, "POST", `/comments/${id}/replies`, { body: "Fixed in 1.2.3" });
      const resolved = await w.call(w.keys.rw, "PATCH", `/comments/${id}`, { status: "resolved" });
      const view = await json<{ comment: Comment; replies: Reply[] }>(
        await w.call(w.users.mod, "GET", `/comments/${id}`),
      );
      expect((await json<{ comment: Comment }>(resolved)).comment.resolvedBy).toEqual({
        type: "api_key",
        id: w.keyIds.rw,
        name: "rw",
      });
      expect(view.replies.at(-1)?.author).toEqual({ type: "api_key", id: w.keyIds.rw, name: "rw" });
      expect(events.map((e) => e.type)).toEqual([
        "comment.created",
        "reply.created",
        "comment.mentioned",
        "reply.created",
        "comment.status_changed",
      ]);
      expect(events.every((e) => e.commentId === id)).toBe(true);
      expect(events[3]?.actor).toEqual({ type: "api_key", id: w.keyIds.rw, name: "rw" });
    } finally {
      await w.t.close();
    }
  });
});
