import { newId, schema } from "@overmark/db";
import { apiErrorSchema, type Comment, type CommentDetail } from "@overmark/shared";
import { and, eq, sql } from "drizzle-orm";
import { pino } from "pino";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Plans } from "../../plans";
import { createPlans } from "../../plans";
import * as apiKeys from "../../services/api-keys";
import { userCaller } from "../../test/helpers";
import {
  COMMENT_DOMAINS,
  createWorld,
  insertMention,
  postComment,
  type SeededComments,
  seedComments,
  setVisibility,
  type World,
} from "../../test/world";
import { databaseReachable } from "../../test-db";
import { DEFAULT_RATE_LIMITS } from "../rate-limit";

// Behaviour of comments and replies over REST (comments design part A, tests 6–14 and 17–20).

const reachable = await databaseReachable();
const URL_P1 = (path = "/x") => `https://${COMMENT_DOMAINS.P1}${path}`;

async function json<T>(res: Response): Promise<T> {
  return (await res.json()) as T;
}

describe.skipIf(!reachable)("comments over REST", () => {
  let w: World;
  let s: SeededComments;

  beforeAll(async () => {
    w = await createWorld();
    s = await seedComments(w);
  });
  afterAll(() => w?.t.close());

  const fresh = (cred: Parameters<World["call"]>[0], body: Record<string, unknown> = {}) =>
    postComment(w, cred, w.P1, { body: "fresh thread", url: URL_P1(), ...body });

  describe("test 6: own versus others", () => {
    beforeAll(() => setVisibility(w, w.P1, "all"));

    it.each(["rep", "guest"] as const)(
      "%s edits, resolves, assigns and deletes their own comment",
      async (who) => {
        const cred = who === "rep" ? w.users.rep : w.guests.p1.token;
        const id = await fresh(cred);
        const edit = await w.call(cred, "PATCH", `/comments/${id}`, { body: "edited" });
        expect(edit.status).toBe(200);
        expect((await json<{ comment: Comment }>(edit)).comment.editedAt).not.toBeNull();
        expect(
          (await w.call(cred, "PATCH", `/comments/${id}`, { status: "resolved" })).status,
        ).toBe(200);
        expect(
          (await w.call(cred, "PATCH", `/comments/${id}`, { assigneeId: w.users.mod.userId }))
            .status,
        ).toBe(200);
        expect((await w.call(cred, "DELETE", `/comments/${id}`)).status).toBe(204);
      },
    );

    it.each(["rep", "guest"] as const)(
      "%s gets 403 on every manage operation on another's visible comment",
      async (who) => {
        const cred = who === "rep" ? w.users.rep : w.guests.p1.token;
        for (const body of [
          { body: "x" },
          { status: "resolved" },
          { assigneeId: w.users.rep.userId },
        ]) {
          const res = await w.call(cred, "PATCH", `/comments/${s.mod}`, body);
          expect(res.status).toBe(403);
        }
        expect((await w.call(cred, "DELETE", `/comments/${s.mod}`)).status).toBe(403);
        const view = await json<{ comment: Comment }>(
          await w.call(cred, "GET", `/comments/${s.mod}`),
        );
        expect(view.comment.canManage).toBe(false);
      },
    );

    it.each(["mod", "keyRW"] as const)("%s does all four on any thread", async (who) => {
      const cred = who === "mod" ? w.users.mod : w.keys.rw;
      for (const author of [w.users.rep, w.guests.p1.token, w.keys.rw, w.users.padmin]) {
        const id = await fresh(author);
        expect((await w.call(cred, "PATCH", `/comments/${id}`, { body: "moderated" })).status).toBe(
          200,
        );
        expect(
          (await w.call(cred, "PATCH", `/comments/${id}`, { status: "in_progress" })).status,
        ).toBe(200);
        expect(
          (await w.call(cred, "PATCH", `/comments/${id}`, { assigneeId: w.users.rep.userId }))
            .status,
        ).toBe(200);
        expect((await w.call(cred, "DELETE", `/comments/${id}`)).status).toBe(204);
      }
    });

    it("a read-only key gets 403 read_only on every write, even its own organization's threads", async () => {
      const id = await fresh(w.users.rep);
      for (const [method, path, body] of [
        ["POST", `/projects/${w.P1}/comments`, { body: "x", url: URL_P1() }],
        ["PATCH", `/comments/${id}`, { status: "resolved" }],
        ["DELETE", `/comments/${id}`, undefined],
        ["POST", `/comments/${id}/replies`, { body: "x" }],
      ] as const) {
        const res = await w.call(w.keys.ro, method, path, body);
        expect(res.status).toBe(403);
        expect(apiErrorSchema.parse(await res.json()).error.code).toBe("read_only");
      }
      // But it reads, diagnostics included.
      expect((await w.call(w.keys.ro, "GET", `/comments/${id}`)).status).toBe(200);
    });

    it("a key-authored comment is manageable by staff and keys only", async () => {
      const id = await fresh(w.keys.rw);
      const view = await json<{ comment: Comment }>(
        await w.call(w.users.rep, "GET", `/comments/${id}`),
      );
      expect(view.comment.canManage).toBe(false);
      expect((await w.call(w.users.rep, "PATCH", `/comments/${id}`, { body: "x" })).status).toBe(
        403,
      );
      expect(
        (await w.call(w.guests.p1.token, "PATCH", `/comments/${id}`, { status: "resolved" }))
          .status,
      ).toBe(403);
      // The key itself manages it through comment.moderate, not as its author.
      expect((await w.call(w.keys.rw, "PATCH", `/comments/${id}`, { body: "by key" })).status).toBe(
        200,
      );
      expect((await w.call(w.users.padmin, "DELETE", `/comments/${id}`)).status).toBe(204);
    });

    it("a project-scoped key sees and writes only its projects", async () => {
      const p2 = await postComment(w, w.keys.p2, w.P2, {
        body: "from p2 key",
        url: `https://${COMMENT_DOMAINS.P2}/`,
      });
      expect((await w.call(w.keys.p2, "GET", `/comments/${p2}`)).status).toBe(200);
      expect((await w.call(w.keys.p2, "GET", `/projects/${w.P2}/comments`)).status).toBe(200);
      for (const [method, path, body] of [
        ["GET", `/projects/${w.P1}/comments`, undefined],
        ["GET", `/projects/${w.P1}/comments/counts`, undefined],
        ["GET", `/projects/${w.P1}/people`, undefined],
        ["POST", `/projects/${w.P1}/comments`, { body: "x", url: URL_P1() }],
        ["GET", `/comments/${s.rep}`, undefined],
        ["PATCH", `/comments/${s.rep}`, { status: "resolved" }],
        ["DELETE", `/comments/${s.rep}`, undefined],
        ["POST", `/comments/${s.rep}/replies`, { body: "x" }],
      ] as const) {
        expect((await w.call(w.keys.p2, method, path, body)).status, `${method} ${path}`).toBe(404);
      }
    });
  });

  // Console logs follow the comment's visibility since screenshots design §12 (owner answer 3);
  // metadata and the user agent stay staff, keys and the author.
  describe("diagnostics: console logs, metadata and user agent (§4.2)", () => {
    let id: string;
    beforeAll(async () => {
      await setVisibility(w, w.P1, "all");
      id = await fresh(w.users.rep, {
        userAgent: "Agent/1",
        consoleLogs: [{ level: "error", message: "boom" }],
        metadata: { plan: "pro" },
      });
    });

    it.each([
      ["author (rep)", "rep", true],
      ["moderator", "mod", true],
      ["project admin", "padmin", true],
      ["organization owner", "owner", true],
      ["instance admin", "root", true],
      ["read-only key", "keyRO", true],
      ["read-write key", "keyRW", true],
      ["guest (another reporter)", "guest", false],
    ] as const)("%s sees them: %s", async (_, who, sees) => {
      const cred =
        who === "keyRO"
          ? w.keys.ro
          : who === "keyRW"
            ? w.keys.rw
            : who === "guest"
              ? w.guests.p1.token
              : w.users[who];
      const { comment } = await json<{ comment: CommentDetail }>(
        await w.call(cred, "GET", `/comments/${id}`),
      );
      // Everyone who may see the comment sees its console logs (owner answer 3).
      expect(comment.consoleLogs).toEqual([{ level: "error", message: "boom" }]);
      if (sees) {
        expect(comment.userAgent).toBe("Agent/1");
        expect(comment.metadata).toEqual({ plan: "pro" });
      } else {
        expect(comment.userAgent).toBeNull();
        expect(comment.metadata).toEqual({});
      }
    });

    it("lists never carry them", async () => {
      const list = await json<{ items: Record<string, unknown>[] }>(
        await w.call(w.users.mod, "GET", `/projects/${w.P1}/comments`),
      );
      for (const item of list.items) {
        expect(item).not.toHaveProperty("consoleLogs");
        expect(item).not.toHaveProperty("metadata");
        expect(item).not.toHaveProperty("userAgent");
      }
    });
  });

  describe("test 7: hidden equals missing (reporter, own mode)", () => {
    beforeAll(() => setVisibility(w, w.P1, "own"));

    it.each([
      ["GET", (id: string) => `/comments/${id}`, undefined],
      ["PATCH", (id: string) => `/comments/${id}`, { status: "resolved" }],
      ["DELETE", (id: string) => `/comments/${id}`, undefined],
      ["POST", (id: string) => `/comments/${id}/replies`, { body: "x" }],
      ["PATCH", (id: string) => `/comments/${id}/replies/AAAAAAAAAAAAAAAAAAAA`, { body: "x" }],
      ["DELETE", (id: string) => `/comments/${id}/replies/AAAAAAAAAAAAAAAAAAAA`, undefined],
    ] as const)("%s %s gives the body of a random id", async (method, path, body) => {
      for (const cred of [w.users.rep, w.guests.p1.token]) {
        const hidden = await w.call(cred, method, path(s.mod), body);
        const missing = await w.call(cred, method, path(newId()), body);
        expect(hidden.status).toBe(404);
        expect(missing.status).toBe(404);
        expect(await hidden.text()).toBe(await missing.text());
      }
    });

    it("a thread of a foreign project gives the same body too", async () => {
      const foreign = await w.call(w.users.rep, "GET", `/comments/${s.x1}`);
      const missing = await w.call(w.users.rep, "GET", `/comments/${newId()}`);
      expect(await foreign.text()).toBe(await missing.text());
    });
  });

  describe("test 8: list filters narrow and never widen", () => {
    let pctId: string;
    let underId: string;
    beforeAll(async () => {
      await setVisibility(w, w.P1, "all");
      pctId = await fresh(w.users.mod, { body: "100% sure" });
      underId = await fresh(w.users.mod, { body: "snake_case name" });
    });

    it("q takes % and _ literally", async () => {
      const ids = async (q: string) =>
        (
          await json<{ items: Comment[] }>(
            await w.call(
              w.users.mod,
              "GET",
              `/projects/${w.P1}/comments?q=${encodeURIComponent(q)}`,
            ),
          )
        ).items.map((i) => i.id);
      expect(await ids("0%")).toEqual([pctId]);
      expect(await ids("e_c")).toEqual([underId]);
      expect(await ids("%%")).toEqual([]);
      expect(await ids("__")).toEqual([]);
      expect(await ids("\\\\")).toEqual([]);
      const short = await w.call(w.users.mod, "GET", `/projects/${w.P1}/comments?q=x`);
      expect(short.status).toBe(400);
    });

    it("exactPage is set only on lists filtered by url, true where the query matches", async () => {
      const res = await json<{ items: Comment[] }>(
        await w.call(
          w.users.mod,
          "GET",
          `/projects/${w.P1}/comments?url=${encodeURIComponent(URL_P1("/a?id=5"))}`,
        ),
      );
      const byId = new Map(res.items.map((i) => [i.id, i.exactPage]));
      expect(byId.get(s.guest)).toBe(true);
      expect(byId.get(s.rep)).toBe(false);
      const plain = await json<{ items: Comment[] }>(
        await w.call(w.users.mod, "GET", `/projects/${w.P1}/comments`),
      );
      for (const item of plain.items) expect(item).not.toHaveProperty("exactPage");
    });

    it("an invalid url filter is 400, never a 500", async () => {
      for (const bad of ["not a url", "javascript:alert(1)", "https://u:p@shop.test/"]) {
        const res = await w.call(
          w.users.mod,
          "GET",
          `/projects/${w.P1}/comments?url=${encodeURIComponent(bad)}`,
        );
        expect(res.status).toBe(400);
      }
    });

    it("assignee=me and author=me for an API key: nothing assigned, its own rows", async () => {
      const assigned = await json<{ items: Comment[] }>(
        await w.call(w.keys.rw, "GET", `/projects/${w.P1}/comments?assignee=me`),
      );
      expect(assigned.items).toEqual([]);
      const mine = await json<{ items: Comment[] }>(
        await w.call(w.keys.rw, "GET", `/projects/${w.P1}/comments?author=me`),
      );
      expect(mine.items.length).toBeGreaterThan(0);
      for (const item of mine.items) {
        expect(item.author).toMatchObject({ type: "api_key", id: w.keyIds.rw });
      }
    });

    it("a search that runs past the statement timeout is 503 busy", async () => {
      const comments = await import("../../services/comments/comments");
      const original = comments.SEARCH_TIMEOUT_MS;
      expect(original).toBe(2000);
      // Make the statement slow instead of the timeout short: a body filter calling pg_sleep is
      // not reachable from the API, so check the mapping through the error handler directly.
      const { createErrorHandler } = await import("../errors");
      const handler = createErrorHandler(pino({ level: "silent" }));
      const fakeContext = {
        req: { method: "GET", path: "/x", raw: new Request("http://x/") },
        header: () => {},
        json: (body: unknown, status: number) => new Response(JSON.stringify(body), { status }),
      };
      for (const code of ["57014", "40P01", "55P03"]) {
        const err = Object.assign(new Error("db"), {
          cause: Object.assign(new Error("x"), { code }),
        });
        const res = handler(err, fakeContext as never);
        expect((res as Response).status).toBe(503);
      }
    });

    it("the search runs with a 2 s statement timeout in a read-only transaction", async () => {
      const seen: string[] = [];
      const { list } = await import("../../services/comments/comments");
      const { loadProject } = await import("../../services/access");
      const { resolveActor } = await import("../../auth/actor");
      const actor = (await resolveActor(w.t, new Headers({ cookie: w.users.mod.cookie }))).actor;
      const p = await loadProject(w.t.db, actor, w.P1);
      // Wrap the pool to observe the settings inside the search's transaction.
      const db = w.t.db;
      const original = db.transaction.bind(db);
      db.transaction = (async (cb: (tx: never) => unknown, config?: unknown) =>
        original(async (tx) => {
          const [row] = await tx.execute<{ t: string; ro: string }>(
            sql`select current_setting('statement_timeout') as t, current_setting('transaction_read_only') as ro`,
          );
          seen.push(`${row?.ro}`);
          const result = await cb(tx as never);
          const [after] = await tx.execute<{ t: string }>(
            sql`select current_setting('statement_timeout') as t`,
          );
          seen.push(`${after?.t}`);
          return result;
        }, config as never)) as typeof db.transaction;
      try {
        await list(db, actor, p, { q: "thread" }, w.t.config.publicUrl);
      } finally {
        db.transaction = original;
      }
      expect(seen).toEqual(["on", "2s"]);
    });
  });

  describe("test 9: cursor pagination over identical timestamps", () => {
    let projectId: string;
    let ids: string[];
    beforeAll(async () => {
      const { insertProject } = await import("../../test/helpers");
      projectId = await insertProject(w.t.db, w.O1, "Cursor");
      await w.t.db
        .update(schema.project)
        .set({ allowedDomains: ["cursor.test"] })
        .where(eq(schema.project.id, projectId));
      const at = new Date("2026-11-16T12:00:00.123456Z");
      ids = Array.from({ length: 30 }, () => newId());
      await w.t.db.insert(schema.comment).values(
        ids.map((id) => ({
          id,
          projectId,
          authorType: "user",
          authorId: w.users.owner.userId,
          authorName: "Owner",
          body: `same time ${id}`,
          url: "https://cursor.test/",
          urlPath: "/",
          createdAt: sql`'2026-11-16T12:00:00.123456Z'::timestamptz`,
          lastActivityAt: at,
        })),
      );
    });

    it.each([1, 7, 30, 100])("limit %i returns every row exactly once", async (limit) => {
      const seen: string[] = [];
      let cursor: string | null = null;
      let pages = 0;
      do {
        const qs: string = `limit=${limit}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;
        const res = await w.call(w.users.owner, "GET", `/projects/${projectId}/comments?${qs}`);
        expect(res.status).toBe(200);
        const page = await json<{ items: Comment[]; nextCursor: string | null }>(res);
        expect(page.items.length).toBeLessThanOrEqual(limit);
        seen.push(...page.items.map((i) => i.id));
        cursor = page.nextCursor;
        pages++;
        expect(pages).toBeLessThan(100);
      } while (cursor);
      expect(seen).toHaveLength(30);
      expect(new Set(seen).size).toBe(30);
      expect([...seen].sort()).toEqual([...ids].sort());
      // Same timestamp: ordered by id descending.
      expect(seen).toEqual([...ids].sort().reverse());
    });

    it("rows inserted at the same instant during the walk do not disturb rows present throughout", async () => {
      const seen: string[] = [];
      const first = await json<{ items: Comment[]; nextCursor: string }>(
        await w.call(w.users.owner, "GET", `/projects/${projectId}/comments?limit=10`),
      );
      seen.push(...first.items.map((i) => i.id));
      const late = newId();
      await w.t.db.insert(schema.comment).values({
        id: late,
        projectId,
        authorType: "user",
        authorId: w.users.owner.userId,
        authorName: "Owner",
        body: "late",
        url: "https://cursor.test/",
        urlPath: "/",
        createdAt: sql`'2026-11-16T12:00:00.123456Z'::timestamptz`,
      });
      let cursor: string | null = first.nextCursor;
      while (cursor) {
        const page: { items: Comment[]; nextCursor: string | null } = await json(
          await w.call(
            w.users.owner,
            "GET",
            `/projects/${projectId}/comments?limit=10&cursor=${encodeURIComponent(cursor)}`,
          ),
        );
        seen.push(...page.items.map((i) => i.id));
        cursor = page.nextCursor;
      }
      for (const id of ids) expect(seen.filter((x) => x === id)).toHaveLength(1);
      await w.t.db.delete(schema.comment).where(eq(schema.comment.id, late));
    });

    it("malformed cursors are 400", async () => {
      const b64 = (s: string) => Buffer.from(s).toString("base64url");
      for (const cursor of [
        "garbage",
        b64("2026-11-16T12:00:00.123Z|abc"),
        b64("2026-99-99T12:00:00.123456Z|abc"),
        b64("0000-01-01T00:00:00.000000Z|abc"),
        b64("2026-11-16T12:00:00.123456Z|bad id"),
        b64("2026-11-16T12:00:00.123456Z|a|b"),
        b64("2026-11-16T12:00:00.123456Z"),
      ]) {
        const res = await w.call(
          w.users.owner,
          "GET",
          `/projects/${projectId}/comments?cursor=${encodeURIComponent(cursor)}`,
        );
        expect(res.status, cursor).toBe(400);
        expect(apiErrorSchema.parse(await res.json()).error.code).toBe("validation");
      }
    });
  });

  describe("test 10: create validation", () => {
    const post = (body: unknown, cred: Parameters<World["call"]>[0] = w.users.rep) =>
      w.call(cred, "POST", `/projects/${w.P1}/comments`, body);

    it("each field over its limit, unknown keys, non-finite numbers and half an anchor → 400", async () => {
      const cases: unknown[] = [
        { body: "x".repeat(10_001), url: URL_P1() },
        { body: "x", url: URL_P1(), pageTitle: "x".repeat(301) },
        { body: "x", url: URL_P1(), userAgent: "x".repeat(501) },
        {
          body: "x",
          url: URL_P1(),
          anchor: {
            selector: "x".repeat(1001),
            xpath: "/a",
            textSnippet: "a",
            offsetX: 0,
            offsetY: 0,
          },
        },
        { body: "x", url: URL_P1(), anchor: { selector: "#a" } },
        { body: "x", url: URL_P1(), viewport: { w: 100 } },
        { body: "x", url: URL_P1(), extra: true },
        { body: "x", url: URL_P1(), metadata: { "bad key": 1 } },
        { body: "x", url: URL_P1(), consoleLogs: Array(51).fill({ level: "log", message: "m" }) },
        { body: "a\u0000b", url: URL_P1() },
        { body: "a\u202eb", url: URL_P1() },
        { body: "x", url: URL_P1(), pageTitle: "a\nb" },
      ];
      for (const body of cases) {
        const res = await post(body);
        expect(res.status, JSON.stringify(body).slice(0, 80)).toBe(400);
        expect(apiErrorSchema.parse(await res.json()).error.code).toBe("validation");
      }
      // JSON cannot carry NaN or Infinity; a raw body with them is not JSON.
      const raw = await w.t.request(`/api/v1/projects/${w.P1}/comments`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${w.guests.p1.token}`,
        },
        body: `{"body":"x","url":"${URL_P1()}","viewport":{"w":NaN,"h":1,"dpr":1,"scrollX":0,"scrollY":0}}`,
      });
      expect(raw.status).toBe(400);
      // 1e400 parses to Infinity in JSON.parse: refused as non-finite, not stored.
      const huge = await w.t.request(`/api/v1/projects/${w.P1}/comments`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${w.guests.p1.token}`,
        },
        body: `{"body":"x","url":"${URL_P1()}","viewport":{"w":1,"h":1,"dpr":1e400,"scrollX":0,"scrollY":0}}`,
      });
      expect(huge.status).toBe(400);
    });

    it("a URL outside the allowed domains, credentials or non-http → 400 validation", async () => {
      for (const url of [
        "https://evil.test/",
        "https://shop.test.evil.test/",
        "https://user:pw@shop.test/",
        "ftp://shop.test/",
        "javascript:alert(1)",
        "not a url",
      ]) {
        const res = await post({ body: "x", url });
        expect(res.status, url).toBe(400);
      }
    });

    it("a project without allowed domains accepts no comments", async () => {
      const { insertProject } = await import("../../test/helpers");
      const bare = await insertProject(w.t.db, w.O1, "Bare");
      const res = await w.call(w.users.owner, "POST", `/projects/${bare}/comments`, {
        body: "x",
        url: "https://anything.test/",
      });
      expect(res.status).toBe(400);
    });

    it("a body of 64 kB + 1 → 413, never 500", async () => {
      const res = await w.t.request(`/api/v1/projects/${w.P1}/comments`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${w.guests.p1.token}`,
        },
        body: JSON.stringify({ body: "x", url: URL_P1(), pad: "y".repeat(64 * 1024) }),
      });
      expect(res.status).toBe(413);
    });

    it("stores the cleaned URL without tracking or secret parameters", async () => {
      const id = await postComment(w, w.users.rep, w.P1, {
        body: "x",
        url: "https://shop.test/cart/?utm_source=x&token=secret&b=2&a=1#section",
      });
      const { comment } = await json<{ comment: Comment }>(
        await w.call(w.users.rep, "GET", `/comments/${id}`),
      );
      expect(comment.url).toBe("https://shop.test/cart/?a=1&b=2");
      expect(comment.urlPath).toBe("/cart");
      expect(comment.urlOrigin).toBe("https://shop.test");
    });

    it("a body with CRLF is stored with LF; anchor and viewport round-trip", async () => {
      const anchor = {
        selector: "#a",
        xpath: "/html/body",
        textSnippet: "Buy\nnow",
        offsetX: 0.5,
        offsetY: 1,
      };
      const viewport = { w: 390, h: 844, dpr: 3, scrollX: 0, scrollY: -5 };
      const id = await postComment(w, w.users.rep, w.P1, {
        body: "line1\r\nline2",
        url: URL_P1(),
        anchor,
        viewport,
      });
      const { comment } = await json<{ comment: Comment }>(
        await w.call(w.users.rep, "GET", `/comments/${id}`),
      );
      expect(comment.body).toBe("line1\nline2");
      expect(comment.anchor).toEqual(anchor);
      expect(comment.viewport).toEqual(viewport);
    });
  });

  describe("test 11: status", () => {
    it("resolved sets resolved_* to the caller; leaving clears all four", async () => {
      const id = await fresh(w.users.rep);
      const resolved = await json<{ comment: Comment }>(
        await w.call(w.users.mod, "PATCH", `/comments/${id}`, { status: "resolved" }),
      );
      expect(resolved.comment.status).toBe("resolved");
      expect(resolved.comment.resolvedAt).not.toBeNull();
      expect(resolved.comment.resolvedBy).toEqual({
        type: "user",
        id: w.users.mod.userId,
        name: "Moderator",
      });
      const reopened = await json<{ comment: Comment }>(
        await w.call(w.users.mod, "PATCH", `/comments/${id}`, { status: "open" }),
      );
      expect(reopened.comment.resolvedAt).toBeNull();
      expect(reopened.comment.resolvedBy).toBeNull();
      const [row] = await w.t.db.select().from(schema.comment).where(eq(schema.comment.id, id));
      expect([
        row?.resolvedAt,
        row?.resolvedByType,
        row?.resolvedById,
        row?.resolvedByName,
      ]).toEqual([null, null, null, null]);
    });

    it("any status may follow any other", async () => {
      const id = await fresh(w.users.rep);
      for (const status of ["in_progress", "resolved", "in_progress", "open", "resolved", "open"]) {
        const res = await w.call(w.users.mod, "PATCH", `/comments/${id}`, { status });
        expect((await json<{ comment: Comment }>(res)).comment.status).toBe(status);
      }
    });

    it("setting the same status changes nothing (no activity, same resolver)", async () => {
      const id = await fresh(w.users.rep);
      const first = await json<{ comment: Comment }>(
        await w.call(w.users.mod, "PATCH", `/comments/${id}`, { status: "resolved" }),
      );
      const again = await json<{ comment: Comment }>(
        await w.call(w.keys.rw, "PATCH", `/comments/${id}`, { status: "resolved" }),
      );
      expect(again.comment.lastActivityAt).toBe(first.comment.lastActivityAt);
      expect(again.comment.resolvedBy).toEqual(first.comment.resolvedBy);
      expect(again.comment.resolvedAt).toBe(first.comment.resolvedAt);
    });

    it("activity moves for status and assignee changes, not for body edits", async () => {
      const id = await fresh(w.users.rep);
      const get = async () =>
        (await json<{ comment: Comment }>(await w.call(w.users.mod, "GET", `/comments/${id}`)))
          .comment.lastActivityAt;
      const t0 = await get();
      await w.call(w.users.mod, "PATCH", `/comments/${id}`, { body: "edit" });
      expect(await get()).toBe(t0);
      await w.call(w.users.mod, "PATCH", `/comments/${id}`, { status: "in_progress" });
      const t1 = await get();
      expect(t1 > t0).toBe(true);
      await w.call(w.users.mod, "PATCH", `/comments/${id}`, { assigneeId: w.users.mod.userId });
      expect((await get()) > t1).toBe(true);
    });

    it("body, status and assignee in one PATCH apply together", async () => {
      const id = await fresh(w.users.rep);
      const { comment } = await json<{ comment: Comment }>(
        await w.call(w.users.mod, "PATCH", `/comments/${id}`, {
          body: "all three",
          status: "resolved",
          assigneeId: w.users.padmin.userId,
        }),
      );
      expect(comment).toMatchObject({
        body: "all three",
        status: "resolved",
        assignee: { id: w.users.padmin.userId, name: "Project Admin" },
      });
    });

    it("a failing part rolls back the earlier parts", async () => {
      const id = await fresh(w.users.rep);
      const res = await w.call(w.users.mod, "PATCH", `/comments/${id}`, {
        body: "should not stick",
        status: "resolved",
        assigneeId: w.users.stranger.userId,
      });
      expect(res.status).toBe(400);
      const [row] = await w.t.db.select().from(schema.comment).where(eq(schema.comment.id, id));
      expect(row?.body).toBe("fresh thread");
      expect(row?.status).toBe("open");
    });
  });

  describe("test 12: assign", () => {
    beforeAll(() => setVisibility(w, w.P1, "own"));

    it("a guest id, a stranger's id, another org's user and a random id give the same 400", async () => {
      const id = await fresh(w.users.mod);
      const bodies: string[] = [];
      for (const target of [
        w.guests.p1.id,
        w.users.stranger.userId,
        w.users.xowner.userId,
        w.users.rep2.userId,
        newId(),
      ]) {
        const res = await w.call(w.users.mod, "PATCH", `/comments/${id}`, { assigneeId: target });
        expect(res.status).toBe(400);
        bodies.push(await res.text());
      }
      expect(new Set(bodies).size).toBe(1);
    });

    it("users with a project role or an organization role are assignable; the assignee then reads the thread", async () => {
      const id = await fresh(w.users.mod);
      expect((await w.call(w.users.rep, "GET", `/comments/${id}`)).status).toBe(404);
      for (const u of [w.users.orgAdmin, w.users.owner, w.users.padmin, w.users.rep]) {
        const res = await w.call(w.users.mod, "PATCH", `/comments/${id}`, { assigneeId: u.userId });
        expect(res.status).toBe(200);
      }
      // Now assigned to the reporter, who sees it in own mode.
      expect((await w.call(w.users.rep, "GET", `/comments/${id}`)).status).toBe(200);
      const list = await json<{ items: Comment[] }>(
        await w.call(w.users.rep, "GET", `/projects/${w.P1}/comments?assignee=me`),
      );
      expect(list.items.map((i) => i.id)).toEqual([id]);
      // Unassign: the reporter loses it again.
      expect(
        (await w.call(w.users.mod, "PATCH", `/comments/${id}`, { assigneeId: null })).status,
      ).toBe(200);
      expect((await w.call(w.users.rep, "GET", `/comments/${id}`)).status).toBe(404);
    });

    it("the instance admin without membership is not assignable", async () => {
      const id = await fresh(w.users.mod);
      const res = await w.call(w.users.mod, "PATCH", `/comments/${id}`, {
        assigneeId: w.users.root.userId,
      });
      expect(res.status).toBe(400);
    });
  });

  describe("test 13: replies", () => {
    beforeAll(() => setVisibility(w, w.P1, "all"));

    it("reply_count follows creates and deletes; replies come oldest first", async () => {
      const id = await fresh(w.users.rep);
      const ids: string[] = [];
      for (const cred of [w.users.mod, w.guests.p1.token, w.keys.rw]) {
        const res = await w.call(cred, "POST", `/comments/${id}/replies`, { body: "r" });
        const body = await json<{ reply: { id: string }; comment: Comment }>(res);
        ids.push(body.reply.id);
        expect(body.comment.replyCount).toBe(ids.length);
      }
      const thread = await json<{ comment: Comment; replies: { id: string }[] }>(
        await w.call(w.users.rep, "GET", `/comments/${id}`),
      );
      expect(thread.replies.map((r) => r.id)).toEqual(ids);
      expect(thread.comment.replyCount).toBe(3);
      await w.call(w.users.mod, "DELETE", `/comments/${id}/replies/${ids[1]}`);
      const after = await json<{ comment: Comment; replies: { id: string }[] }>(
        await w.call(w.users.rep, "GET", `/comments/${id}`),
      );
      expect(after.comment.replyCount).toBe(2);
      expect(after.replies.map((r) => r.id)).toEqual([ids[0], ids[2]]);
    });

    it("the 201st reply → 409 conflict", async () => {
      const id = await fresh(w.users.rep);
      await w.t.db.insert(schema.commentReply).values(
        Array.from({ length: 199 }, (_, i) => ({
          id: newId(),
          commentId: id,
          authorType: "user",
          authorId: w.users.rep.userId,
          authorName: "Reporter",
          body: `r${i}`,
        })),
      );
      await w.t.db.update(schema.comment).set({ replyCount: 199 }).where(eq(schema.comment.id, id));
      expect(
        (await w.call(w.users.rep, "POST", `/comments/${id}/replies`, { body: "200" })).status,
      ).toBe(201);
      const res = await w.call(w.users.rep, "POST", `/comments/${id}/replies`, { body: "201" });
      expect(res.status).toBe(409);
      expect(apiErrorSchema.parse(await res.json()).error.code).toBe("conflict");
      const thread = await json<{ replies: unknown[] }>(
        await w.call(w.users.rep, "GET", `/comments/${id}`),
      );
      expect(thread.replies).toHaveLength(200);
    });

    it("edit and delete by the author and by a moderator; editedAt set", async () => {
      const id = await fresh(w.users.rep);
      const mk = async () =>
        (
          await json<{ reply: { id: string } }>(
            await w.call(w.users.rep, "POST", `/comments/${id}/replies`, { body: "mine" }),
          )
        ).reply.id;
      const a = await mk();
      const edited = await json<{ reply: { body: string; editedAt: string | null } }>(
        await w.call(w.users.rep, "PATCH", `/comments/${id}/replies/${a}`, { body: "edited" }),
      );
      expect(edited.reply).toMatchObject({ body: "edited" });
      expect(edited.reply.editedAt).not.toBeNull();
      expect(
        (await w.call(w.users.mod, "PATCH", `/comments/${id}/replies/${a}`, { body: "mod" }))
          .status,
      ).toBe(200);
      expect((await w.call(w.users.rep, "DELETE", `/comments/${id}/replies/${a}`)).status).toBe(
        204,
      );
      const b = await mk();
      expect((await w.call(w.users.mod, "DELETE", `/comments/${id}/replies/${b}`)).status).toBe(
        204,
      );
      expect((await w.call(w.users.mod, "DELETE", `/comments/${id}/replies/${b}`)).status).toBe(
        404,
      );
    });

    it("a reply is activity; a reply edit is not", async () => {
      const id = await fresh(w.users.rep);
      const at = async () =>
        (await json<{ comment: Comment }>(await w.call(w.users.rep, "GET", `/comments/${id}`)))
          .comment.lastActivityAt;
      const t0 = await at();
      const r = await json<{ reply: { id: string } }>(
        await w.call(w.users.mod, "POST", `/comments/${id}/replies`, { body: "x" }),
      );
      const t1 = await at();
      expect(t1 > t0).toBe(true);
      await w.call(w.users.mod, "PATCH", `/comments/${id}/replies/${r.reply.id}`, { body: "y" });
      expect(await at()).toBe(t1);
    });
  });

  describe("test 14: delete", () => {
    it("children are gone; an audit row when deleting someone else's or others' replies", async () => {
      const countAudit = async (action: string, target: string) =>
        (
          await w.t.db
            .select()
            .from(schema.auditLog)
            .where(and(eq(schema.auditLog.action, action), eq(schema.auditLog.targetId, target)))
        ).length;
      const own = await fresh(w.users.rep);
      await w.call(w.users.mod, "POST", `/comments/${own}/replies`, { body: "r" });
      await insertMention(w, own, { type: "user", id: w.users.mod.userId });
      // Part B: the author already follows (reason `author`), the replier too.
      expect(
        await w.t.db
          .select()
          .from(schema.commentFollower)
          .where(eq(schema.commentFollower.commentId, own)),
      ).toHaveLength(2);
      expect((await w.call(w.users.rep, "DELETE", `/comments/${own}`)).status).toBe(204);
      // Review L3: the moderator's reply went with it, so the deletion is on record.
      expect(await countAudit("comment.delete", own)).toBe(1);
      for (const table of [schema.commentReply, schema.mention, schema.commentFollower]) {
        expect(await w.t.db.select().from(table).where(eq(table.commentId, own))).toEqual([]);
      }
      const alone = await fresh(w.users.rep);
      await w.call(w.users.rep, "POST", `/comments/${alone}/replies`, { body: "mine" });
      expect((await w.call(w.users.rep, "DELETE", `/comments/${alone}`)).status).toBe(204);
      expect(await countAudit("comment.delete", alone)).toBe(0);

      const others = await fresh(w.users.rep);
      expect((await w.call(w.users.mod, "DELETE", `/comments/${others}`)).status).toBe(204);
      const [row] = await w.t.db
        .select()
        .from(schema.auditLog)
        .where(
          and(eq(schema.auditLog.action, "comment.delete"), eq(schema.auditLog.targetId, others)),
        );
      expect(row?.meta).toEqual({
        commentId: others,
        authorType: "user",
        authorId: w.users.rep.userId,
        replyCount: 0,
        repliesByOthers: 0,
      });
      expect(JSON.stringify(row)).not.toContain("fresh thread");
      expect((await w.call(w.users.mod, "GET", `/comments/${others}`)).status).toBe(404);
    });

    it("deleting someone else's reply is audited as reply.delete; one's own is not", async () => {
      const id = await fresh(w.users.mod);
      const r = await json<{ reply: { id: string } }>(
        await w.call(w.users.rep, "POST", `/comments/${id}/replies`, { body: "secret words" }),
      );
      expect(
        (await w.call(w.keys.rw, "DELETE", `/comments/${id}/replies/${r.reply.id}`)).status,
      ).toBe(204);
      const [row] = await w.t.db
        .select()
        .from(schema.auditLog)
        .where(
          and(eq(schema.auditLog.action, "reply.delete"), eq(schema.auditLog.targetId, r.reply.id)),
        );
      expect(row).toMatchObject({ actorType: "api_key", actorId: w.keyIds.rw });
      expect(row?.meta).toEqual({
        commentId: id,
        replyId: r.reply.id,
        authorType: "user",
        authorId: w.users.rep.userId,
      });
      expect(JSON.stringify(row)).not.toContain("secret words");
      const own = await json<{ reply: { id: string } }>(
        await w.call(w.users.rep, "POST", `/comments/${id}/replies`, { body: "mine" }),
      );
      await w.call(w.users.rep, "DELETE", `/comments/${id}/replies/${own.reply.id}`);
      const audited = await w.t.db
        .select()
        .from(schema.auditLog)
        .where(eq(schema.auditLog.targetId, own.reply.id));
      expect(audited).toEqual([]);
    });

    it("deleting a project takes its comments", async () => {
      const { insertProject } = await import("../../test/helpers");
      const p = await insertProject(w.t.db, w.O1, "Gone");
      await w.t.db
        .update(schema.project)
        .set({ allowedDomains: ["gone.test"] })
        .where(eq(schema.project.id, p));
      const id = await postComment(w, w.users.owner, p, { body: "x", url: "https://gone.test/" });
      expect((await w.call(w.users.owner, "DELETE", `/projects/${p}`)).status).toBe(204);
      expect(await w.t.db.select().from(schema.comment).where(eq(schema.comment.id, id))).toEqual(
        [],
      );
    });
  });

  describe("test 19: attribution", () => {
    it("a key's comment, reply and resolution show the key; after deletion the name stays", async () => {
      const deps = { db: w.t.db, auth: w.t.auth, plans: createPlans(w.t.config) };
      const made = await apiKeys.create(deps, userCaller(w.users.owner.userId), w.O1, {
        name: "Claude",
      });
      const id = await postComment(w, made.key, w.P1, { body: "agent here", url: URL_P1() });
      const reply = await json<{ reply: { author: unknown } }>(
        await w.call(made.key, "POST", `/comments/${id}/replies`, { body: "fixed" }),
      );
      const resolved = await json<{ comment: Comment }>(
        await w.call(made.key, "PATCH", `/comments/${id}`, { status: "resolved" }),
      );
      const ref = { type: "api_key", id: made.apiKey.id, name: "Claude" };
      expect(reply.reply.author).toEqual(ref);
      expect(resolved.comment.author).toEqual(ref);
      expect(resolved.comment.resolvedBy).toEqual(ref);

      await apiKeys.remove(w.t.db, userCaller(w.users.owner.userId), w.O1, made.apiKey.id);
      const after = await json<{ comment: Comment; replies: { author: unknown }[] }>(
        await w.call(w.users.mod, "GET", `/comments/${id}`),
      );
      expect(after.comment.author).toEqual(ref);
      expect(after.comment.resolvedBy).toEqual(ref);
      expect(after.replies[0]?.author).toEqual(ref);
      expect((await w.call(made.key, "GET", `/comments/${id}`)).status).toBe(401);
    });

    it("a user's name is read at read time; a guest's is the snapshot", async () => {
      const id = await fresh(w.users.padmin);
      await w.t.db
        .update(schema.user)
        .set({ name: "Renamed Admin" })
        .where(eq(schema.user.id, w.users.padmin.userId));
      const view = await json<{ comment: Comment }>(
        await w.call(w.users.mod, "GET", `/comments/${id}`),
      );
      expect(view.comment.author.name).toBe("Renamed Admin");
      await w.t.db
        .update(schema.user)
        .set({ name: "Project Admin" })
        .where(eq(schema.user.id, w.users.padmin.userId));
      const g = await fresh(w.guests.p1.token);
      await w.t.db
        .update(schema.projectGuest)
        .set({ name: "Changed" })
        .where(eq(schema.projectGuest.id, w.guests.p1.id));
      const gv = await json<{ comment: Comment }>(
        await w.call(w.users.mod, "GET", `/comments/${g}`),
      );
      expect(gv.comment.author).toEqual({ type: "guest", id: w.guests.p1.id, name: "Gina" });
      await w.t.db
        .update(schema.projectGuest)
        .set({ name: "Gina" })
        .where(eq(schema.projectGuest.id, w.guests.p1.id));
    });
  });

  describe("people (§5.3, part A)", () => {
    it("names only, never an email; own mode lists staff only; prefix q escaped", async () => {
      await setVisibility(w, w.P1, "all");
      const all = await json<{ people: { type: string; name: string; staff: boolean }[] }>(
        await w.call(w.users.rep, "GET", `/projects/${w.P1}/people`),
      );
      const text = JSON.stringify(all);
      expect(text).not.toMatch(/@x\.test/);
      const names = all.people.map((p) => p.name);
      expect(names).toEqual(
        expect.arrayContaining([
          "Owner",
          "Org Admin",
          "Project Admin",
          "Moderator",
          "Reporter",
          "Gina",
        ]),
      );
      expect(names).not.toContain("Root");
      expect(names).not.toContain("Reporter Two");
      expect(names).not.toContain("Gus");
      expect(all.people.find((p) => p.name === "Gina")).toMatchObject({
        type: "guest",
        staff: false,
      });
      expect(all.people.find((p) => p.name === "Reporter")).toMatchObject({ staff: false });
      expect(all.people.find((p) => p.name === "Moderator")).toMatchObject({ staff: true });

      await setVisibility(w, w.P1, "own");
      for (const cred of [w.users.rep, w.guests.p1.token]) {
        const own = await json<{ people: { name: string; staff: boolean }[] }>(
          await w.call(cred, "GET", `/projects/${w.P1}/people`),
        );
        expect(own.people.every((p) => p.staff)).toBe(true);
        expect(own.people.map((p) => p.name)).not.toContain("Gina");
      }
      const q = await json<{ people: { name: string }[] }>(
        await w.call(w.users.mod, "GET", `/projects/${w.P1}/people?q=${encodeURIComponent("%")}`),
      );
      expect(q.people).toEqual([]);
      const limited = await json<{ people: unknown[] }>(
        await w.call(w.users.mod, "GET", `/projects/${w.P1}/people?limit=2`),
      );
      expect(limited.people).toHaveLength(2);
      // `type` narrows to users or guests (the widget's assignee menu asks for users).
      await setVisibility(w, w.P1, "all");
      const users = await json<{ people: { type: string; name: string }[] }>(
        await w.call(w.users.mod, "GET", `/projects/${w.P1}/people?type=user`),
      );
      expect(users.people.length).toBeGreaterThan(0);
      expect(users.people.every((p) => p.type === "user")).toBe(true);
      const guests = await json<{ people: { type: string; name: string }[] }>(
        await w.call(w.users.mod, "GET", `/projects/${w.P1}/people?type=guest`),
      );
      expect(guests.people.map((p) => p.name)).toEqual(["Gina"]);
      expect(
        (await w.call(w.users.mod, "GET", `/projects/${w.P1}/people?type=api_key`)).status,
      ).toBe(400);
    });

    it("id looks up one listed person only (dashboard filter chips, review M3)", async () => {
      await setVisibility(w, w.P1, "all");
      const one = async (cred: Parameters<typeof w.call>[0], id: string) => {
        const res = await w.call(
          cred,
          "GET",
          `/projects/${w.P1}/people?id=${encodeURIComponent(id)}`,
        );
        expect(res.status).toBe(200);
        return (await json<{ people: { type: string; id: string; name: string }[] }>(res)).people;
      };
      expect(await one(w.users.mod, `user:${w.users.rep.userId}`)).toEqual([
        expect.objectContaining({ type: "user", id: w.users.rep.userId, name: "Reporter" }),
      ]);
      expect(await one(w.users.mod, `guest:${w.guests.p1.id}`)).toEqual([
        expect.objectContaining({ type: "guest", name: "Gina" }),
      ]);
      // Not listable on this project: the answer is empty, the same as for an unknown id.
      expect(await one(w.users.mod, `user:${w.users.rep2.userId}`)).toEqual([]);
      expect(await one(w.users.mod, `user:${w.users.root.userId}`)).toEqual([]);
      expect(await one(w.users.mod, `guest:${w.guests.p2.id}`)).toEqual([]);
      expect(await one(w.users.mod, "user:nobody_here")).toEqual([]);
      // A reporter in own mode looks up staff only, like the list.
      await setVisibility(w, w.P1, "own");
      expect(await one(w.users.rep, `guest:${w.guests.p1.id}`)).toEqual([]);
      expect(await one(w.users.rep, `user:${w.users.mod.userId}`)).toHaveLength(1);
      for (const bad of ["api_key:k", "user:", "user:a/b", "x"]) {
        const res = await w.call(
          w.users.mod,
          "GET",
          `/projects/${w.P1}/people?id=${encodeURIComponent(bad)}`,
        );
        expect(res.status, bad).toBe(400);
      }
    });
  });

  describe("test 20: errors and logging", () => {
    it("a failing statement logs no body text", async () => {
      const lines: string[] = [];
      const logger = pino({ level: "info" }, { write: (line: string) => lines.push(line) });
      const t2 = w.t.rebuild({ logger });
      const id = await fresh(w.users.rep);
      // Make the next UPDATE of this row fail inside the database.
      await w.t.db.execute(
        sql.raw(`
        create or replace function overmark_test_fail() returns trigger as $$
        begin raise exception 'forced failure'; end $$ language plpgsql;
        create trigger overmark_test_fail before update on comment
        for each row when (new.body like 'SECRET-BODY%') execute function overmark_test_fail();`),
      );
      try {
        const res = await t2.request(`/api/v1/comments/${id}`, {
          method: "PATCH",
          headers: {
            "content-type": "application/json",
            cookie: w.users.mod.cookie,
            origin: "http://localhost:3100",
          },
          body: JSON.stringify({ body: "SECRET-BODY do not log" }),
        });
        expect(res.status).toBe(500);
        apiErrorSchema.parse(await res.json());
      } finally {
        await w.t.db.execute(
          sql.raw(
            "drop trigger overmark_test_fail on comment; drop function overmark_test_fail();",
          ),
        );
      }
      const all = lines.join("\n");
      expect(all).toContain("unhandled error");
      expect(all).not.toContain("SECRET-BODY");
    });

    it("every error body of the comment routes parses with apiErrorSchema", async () => {
      const responses = [
        await w.call(null, "GET", `/projects/${w.P1}/comments`),
        await w.call(w.users.rep, "GET", `/comments/${newId()}`),
        await w.call(w.users.rep, "POST", `/projects/${w.P1}/comments`, { nope: 1 }),
        await w.call(w.keys.ro, "POST", `/projects/${w.P1}/comments`, { body: "x", url: URL_P1() }),
        await w.call(w.users.rep, "GET", `/projects/${w.P1}/comments?limit=0`),
      ];
      for (const res of responses) {
        expect(res.status).toBeGreaterThanOrEqual(400);
        apiErrorSchema.parse(await res.json());
      }
    });
  });

  describe("test 17: plan seam", () => {
    it("an injected Plans allowing one comment per project → second create 402", async () => {
      const plans: Plans = {
        getLimits: async () => ({
          projects: null,
          members: null,
          apiKeys: null,
          commentsPerProject: 1,
          storageBytes: null,
        }),
        assertWithin: createPlans(w.t.config).assertWithin,
        assertRoom: async () => {},
      };
      const limited: Plans = {
        getLimits: plans.getLimits,
        async assertWithin(_db, _org, key, current) {
          const limit = (await plans.getLimits(_db, _org))[key];
          if (limit !== null && current >= limit) {
            const { ApiError } = await import("@overmark/shared");
            throw new ApiError("plan_limit_reached", "limit", { limit: key, max: limit });
          }
        },
        assertRoom: async () => {},
      };
      const t2 = w.t.rebuild({ plans: limited });
      const { insertProject } = await import("../../test/helpers");
      const p = await insertProject(w.t.db, w.O1, "Limited");
      await w.t.db
        .update(schema.project)
        .set({ allowedDomains: ["lim.test"] })
        .where(eq(schema.project.id, p));
      const post = () =>
        t2.request(`/api/v1/projects/${p}/comments`, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${w.keys.rw}` },
          body: JSON.stringify({ body: "x", url: "https://lim.test/" }),
        });
      expect((await post()).status).toBe(201);
      const second = await post();
      expect(second.status).toBe(402);
      expect(apiErrorSchema.parse(await second.json()).error.code).toBe("plan_limit_reached");
    });

    it("with unlimited plans no count query runs and the project is only share-locked", async () => {
      // Observe every statement of the create's transaction through its handle.
      const statements: string[] = [];
      const db = w.t.db;
      const original = db.transaction.bind(db);
      db.transaction = (async (cb: (tx: never) => unknown, config?: unknown) =>
        original(async (tx) => {
          const session = (
            tx as unknown as { session: { client: { unsafe: (...a: unknown[]) => unknown } } }
          ).session;
          const unsafe = session.client.unsafe.bind(session.client);
          session.client.unsafe = (query: unknown, ...rest: unknown[]) => {
            statements.push(String(query));
            return unsafe(query, ...rest);
          };
          return cb(tx as never);
        }, config as never)) as typeof db.transaction;
      try {
        await fresh(w.users.rep);
      } finally {
        db.transaction = original;
      }
      expect(statements.length).toBeGreaterThan(3);
      const counted = statements.filter((q) => /count\(/i.test(q) && /from "comment"/i.test(q));
      expect(counted).toEqual([]);
      expect(statements.some((q) => /from "project".*for share/is.test(q))).toBe(true);
      expect(statements.some((q) => /from "project".*for update/is.test(q))).toBe(false);
    });
  });

  describe("test 18: rate limits", () => {
    it("commentWrite and commentSearch → 429 with Retry-After; keys are exempt from commentWrite", async () => {
      const t2 = w.t.rebuild({
        rateLimits: {
          ...DEFAULT_RATE_LIMITS,
          inviteLookup: { max: 100, windowMs: 60_000 },
          inviteAccept: { max: 100, windowMs: 60_000 },
          inviteCreate: { max: 100, windowMs: 60_000 },
          commentWrite: { max: 2, windowMs: 60_000 },
          commentRead: { max: 1000, windowMs: 60_000 },
          commentSearch: { max: 2, windowMs: 60_000 },
          mention: { max: 100_000, windowMs: 60_000 },
          widgetIp: { max: 100_000, windowMs: 60_000 },
          widgetWriteIp: { max: 100_000, windowMs: 60_000 },
          widgetSessionIp: { max: 100_000, windowMs: 60_000 },
          widgetGuestsProject: { max: 100_000, windowMs: 60_000 },
          publicWritesProject: { max: 100_000, windowMs: 60_000 },
          widgetConnectIp: { max: 100_000, windowMs: 60_000 },
          instanceLookup: { max: 100_000, windowMs: 60_000 },
          uploadWrite: { max: 100_000, windowMs: 60_000 },
          uploadBytes: { max: 100_000, windowMs: 60_000 },
          uploadIp: { max: 100_000, windowMs: 60_000 },
          uploadBytesProject: { max: 100_000, windowMs: 60_000 },
          attachmentRead: { max: 100_000, windowMs: 60_000 },
          notificationPrefs: { max: 100_000, windowMs: 60_000 },
          unsubscribeIp: { max: 100_000, windowMs: 60_000 },
          guestEmailLink: { max: 100_000, windowMs: 60_000 },
          guestEmailIp: { max: 100_000, windowMs: 60_000 },
          guestEmailAddress: { max: 100_000, windowMs: 60_000 },
          logoWrite: { max: 100_000, windowMs: 60_000 },
          logoRead: { max: 100_000, windowMs: 60_000 },
          mcpUnauthIp: { max: 100_000, windowMs: 60_000 },
          webhookManage: { max: 100_000, windowMs: 60_000 },
          webhookSend: { max: 100_000, windowMs: 60_000 },
        },
      });
      const req = (cred: string, method: string, path: string, body?: unknown) =>
        t2.request(`/api/v1${path}`, {
          method,
          headers: {
            authorization: `Bearer ${cred}`,
            ...(body ? { "content-type": "application/json" } : {}),
          },
          body: body ? JSON.stringify(body) : undefined,
        });
      const create = (cred: string) =>
        req(cred, "POST", `/projects/${w.P1}/comments`, { body: "x", url: URL_P1() });
      expect((await create(w.guests.p1.token)).status).toBe(201);
      expect((await create(w.guests.p1.token)).status).toBe(201);
      const limited = await create(w.guests.p1.token);
      expect(limited.status).toBe(429);
      expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);
      // Replies count against the same bucket.
      expect(
        (await req(w.guests.p1.token, "POST", `/comments/${s.guest}/replies`, { body: "x" }))
          .status,
      ).toBe(429);
      for (let i = 0; i < 4; i++) expect((await create(w.keys.rw)).status).toBe(201);

      const search = (cred: string) => req(cred, "GET", `/projects/${w.P1}/comments?q=thread`);
      expect((await search(w.keys.rw)).status).toBe(200);
      expect((await search(w.keys.rw)).status).toBe(200);
      const s3 = await search(w.keys.rw);
      expect(s3.status).toBe(429);
      expect(s3.headers.get("retry-after")).not.toBeNull();
      // A plain list is not a search.
      expect((await req(w.keys.rw, "GET", `/projects/${w.P1}/comments`)).status).toBe(200);
    });

    it("commentRead → 429 per principal", async () => {
      const t2 = w.t.rebuild({
        rateLimits: {
          ...DEFAULT_RATE_LIMITS,
          inviteLookup: { max: 100, windowMs: 60_000 },
          inviteAccept: { max: 100, windowMs: 60_000 },
          inviteCreate: { max: 100, windowMs: 60_000 },
          commentWrite: { max: 100, windowMs: 60_000 },
          commentRead: { max: 2, windowMs: 60_000 },
          commentSearch: { max: 100, windowMs: 60_000 },
          mention: { max: 100_000, windowMs: 60_000 },
          widgetIp: { max: 100_000, windowMs: 60_000 },
          widgetWriteIp: { max: 100_000, windowMs: 60_000 },
          widgetSessionIp: { max: 100_000, windowMs: 60_000 },
          widgetGuestsProject: { max: 100_000, windowMs: 60_000 },
          publicWritesProject: { max: 100_000, windowMs: 60_000 },
          widgetConnectIp: { max: 100_000, windowMs: 60_000 },
          instanceLookup: { max: 100_000, windowMs: 60_000 },
          uploadWrite: { max: 100_000, windowMs: 60_000 },
          uploadBytes: { max: 100_000, windowMs: 60_000 },
          uploadIp: { max: 100_000, windowMs: 60_000 },
          uploadBytesProject: { max: 100_000, windowMs: 60_000 },
          attachmentRead: { max: 100_000, windowMs: 60_000 },
          notificationPrefs: { max: 100_000, windowMs: 60_000 },
          unsubscribeIp: { max: 100_000, windowMs: 60_000 },
          guestEmailLink: { max: 100_000, windowMs: 60_000 },
          guestEmailIp: { max: 100_000, windowMs: 60_000 },
          guestEmailAddress: { max: 100_000, windowMs: 60_000 },
          logoWrite: { max: 100_000, windowMs: 60_000 },
          logoRead: { max: 100_000, windowMs: 60_000 },
          mcpUnauthIp: { max: 100_000, windowMs: 60_000 },
          webhookManage: { max: 100_000, windowMs: 60_000 },
          webhookSend: { max: 100_000, windowMs: 60_000 },
        },
      });
      const get = () =>
        t2.request(`/api/v1/comments/${s.guest}`, {
          headers: { authorization: `Bearer ${w.guests.p1.token}` },
        });
      expect((await get()).status).toBe(200);
      expect((await get()).status).toBe(200);
      expect((await get()).status).toBe(429);
    });
  });
});
