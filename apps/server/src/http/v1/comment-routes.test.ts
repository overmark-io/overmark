import { apiErrorSchema } from "@overmark/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createWorld,
  postComment,
  type SeededComments,
  seedComments,
  setVisibility,
  type World,
} from "../../test/world";
import { databaseReachable } from "../../test-db";

// Every REST comment route of parts A and B (comments design §8.2, test 5; the inbox, which is
// not bound to one project, is covered in inbox.test.ts): allowed for the lowest
// role or actor that should pass, refused for the one just below, 401 anonymous, 404 for the
// other organization's owner and API key, 404 for a key scoped to another project of the same
// organization, 403 `read_only` for a read-only key on writes. Every error body parses with
// `apiErrorSchema` (test 20).

const reachable = await databaseReachable();

type Actor =
  | "anon"
  | "owner"
  | "padmin"
  | "mod"
  | "rep"
  | "rep2"
  | "stranger"
  | "xowner"
  | "keyRW"
  | "keyRO"
  | "keyP2"
  | "keyX"
  | "guest";

interface Ctx {
  commentId: string;
  replyId: string;
}

interface RouteCase {
  method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
  route: string;
  path: (w: World, c: Ctx) => string;
  body?: (w: World) => unknown;
  /** Fresh targets per request, owned by `owner` of the setup (the reporter by default). */
  setup?: (w: World, author: Actor) => Promise<Ctx>;
  /** [actor, expected status] that must pass: the lowest that should. */
  allow: [Actor, number][];
  /** [actor, expected status] just below. */
  deny: [Actor, number, string][];
  /** Whether this is a write (a read-only key gets 403 read_only). */
  write: boolean;
}

describe.skipIf(!reachable)("comment routes: who may call each", () => {
  let w: World;
  let s: SeededComments;

  const cred = (a: Actor) => {
    switch (a) {
      case "anon":
        return null;
      case "keyRW":
        return w.keys.rw;
      case "keyRO":
        return w.keys.ro;
      case "keyP2":
        return w.keys.p2;
      case "keyX":
        return w.keys.x;
      case "guest":
        return w.guests.p1.token;
      default:
        return w.users[a];
    }
  };

  /** A fresh thread on P1 by `author`, with one reply by the same author. */
  const thread = async (_w: World, author: Actor): Promise<Ctx> => {
    const commentId = await postComment(w, cred(author), w.P1, {
      body: "fresh",
      url: "https://shop.test/fresh",
    });
    const res = await w.call(cred(author), "POST", `/comments/${commentId}/replies`, {
      body: "reply",
    });
    if (res.status !== 201) throw new Error(`reply failed ${res.status}`);
    const replyId = ((await res.json()) as { reply: { id: string } }).reply.id;
    return { commentId, replyId };
  };

  beforeAll(async () => {
    w = await createWorld();
    s = await seedComments(w);
    // Invited-only project: visibility "all", so a reporter sees others' threads and gets 403
    // (not 404) on managing them, which is the "just below" case for manage routes.
    await setVisibility(w, w.P1, "all");
  });
  afterAll(() => w?.t.close());

  const comment = { body: "hi", url: "https://shop.test/x" };

  const ROUTES: RouteCase[] = [
    {
      method: "GET",
      route: "/projects/:projectId/comments",
      path: (w) => `/projects/${w.P1}/comments`,
      allow: [
        ["rep", 200],
        ["guest", 200],
        ["keyRO", 200],
      ],
      deny: [
        ["rep2", 404, "not_found"],
        ["stranger", 404, "not_found"],
      ],
      write: false,
    },
    {
      method: "GET",
      route: "/projects/:projectId/comments/counts",
      path: (w) => `/projects/${w.P1}/comments/counts`,
      allow: [
        ["rep", 200],
        ["guest", 200],
        ["keyRO", 200],
      ],
      deny: [
        ["rep2", 404, "not_found"],
        ["stranger", 404, "not_found"],
      ],
      write: false,
    },
    {
      method: "POST",
      route: "/projects/:projectId/comments",
      path: (w) => `/projects/${w.P1}/comments`,
      body: () => comment,
      allow: [
        ["rep", 201],
        ["guest", 201],
        ["keyRW", 201],
      ],
      deny: [
        ["keyRO", 403, "read_only"],
        ["rep2", 404, "not_found"],
      ],
      write: true,
    },
    {
      method: "GET",
      route: "/projects/:projectId/people",
      path: (w) => `/projects/${w.P1}/people`,
      allow: [
        ["rep", 200],
        ["guest", 200],
        ["keyRO", 200],
      ],
      deny: [["rep2", 404, "not_found"]],
      write: false,
    },
    {
      method: "GET",
      route: "/comments/:commentId",
      path: () => `/comments/${s.rep}`,
      allow: [
        ["rep", 200],
        ["guest", 200],
        ["keyRO", 200],
      ],
      deny: [
        ["rep2", 404, "not_found"],
        ["stranger", 404, "not_found"],
      ],
      write: false,
    },
    {
      method: "PATCH",
      route: "/comments/:commentId (others', moderate)",
      setup: thread,
      path: (_, c) => `/comments/${c.commentId}`,
      body: () => ({ status: "in_progress" }),
      allow: [
        ["mod", 200],
        ["keyRW", 200],
      ],
      deny: [
        ["rep2", 404, "not_found"],
        ["guest", 403, "forbidden"],
        ["keyRO", 403, "read_only"],
      ],
      write: true,
    },
    {
      method: "DELETE",
      route: "/comments/:commentId (others', moderate)",
      setup: thread,
      path: (_, c) => `/comments/${c.commentId}`,
      allow: [
        ["mod", 204],
        ["keyRW", 204],
      ],
      deny: [
        ["guest", 403, "forbidden"],
        ["keyRO", 403, "read_only"],
      ],
      write: true,
    },
    {
      method: "POST",
      route: "/comments/:commentId/replies",
      path: () => `/comments/${s.mod}/replies`,
      body: () => ({ body: "a reply" }),
      allow: [
        ["rep", 201],
        ["guest", 201],
        ["keyRW", 201],
      ],
      deny: [
        ["keyRO", 403, "read_only"],
        ["rep2", 404, "not_found"],
      ],
      write: true,
    },
    {
      method: "PATCH",
      route: "/comments/:commentId/replies/:replyId (others', moderate)",
      setup: thread,
      path: (_, c) => `/comments/${c.commentId}/replies/${c.replyId}`,
      body: () => ({ body: "edited" }),
      allow: [
        ["mod", 200],
        ["keyRW", 200],
      ],
      deny: [
        ["guest", 403, "forbidden"],
        ["keyRO", 403, "read_only"],
      ],
      write: true,
    },
    {
      method: "DELETE",
      route: "/comments/:commentId/replies/:replyId (others', moderate)",
      setup: thread,
      path: (_, c) => `/comments/${c.commentId}/replies/${c.replyId}`,
      allow: [
        ["mod", 204],
        ["keyRW", 204],
      ],
      deny: [
        ["guest", 403, "forbidden"],
        ["keyRO", 403, "read_only"],
      ],
      write: true,
    },
    // Part B: per-person thread state. Keys (read-write too) are refused: `comment.follow`.
    ...(["PUT", "DELETE"] as const).map(
      (method): RouteCase => ({
        method,
        route: "/comments/:commentId/follow",
        path: () => `/comments/${s.mod}/follow`,
        allow: [
          ["rep", 200],
          ["guest", 200],
        ],
        deny: [
          ["keyRW", 403, "forbidden"],
          ["keyRO", 403, "forbidden"],
          ["rep2", 404, "not_found"],
          ["stranger", 404, "not_found"],
        ],
        write: false,
      }),
    ),
    {
      method: "POST",
      route: "/comments/:commentId/read",
      path: () => `/comments/${s.mod}/read`,
      body: () => ({}),
      allow: [
        ["rep", 200],
        ["guest", 200],
      ],
      deny: [
        ["keyRW", 403, "forbidden"],
        ["rep2", 404, "not_found"],
        ["stranger", 404, "not_found"],
      ],
      write: false,
    },
  ];

  const call = (a: Actor, rc: RouteCase, c: Ctx) =>
    w.call(cred(a), rc.method, rc.path(w, c), rc.body?.(w));

  const expectError = async (res: Response, status: number, code: string) => {
    expect(res.status).toBe(status);
    const body = apiErrorSchema.parse(await res.json());
    expect(body.error.code).toBe(code);
  };

  describe.each(ROUTES.map((r) => [`${r.method} ${r.route}`, r] as const))("%s", (_, rc) => {
    const ctx = async (author: Actor = "rep") =>
      rc.setup ? rc.setup(w, author) : ({ commentId: s.rep, replyId: "" } as Ctx);

    it.each(rc.allow)("allows %s → %i", async (actor, status) => {
      const res = await call(actor, rc, await ctx());
      expect(res.status, await res.clone().text()).toBe(status);
    });

    it.each(rc.deny)("refuses %s → %i %s", async (actor, status, code) => {
      await expectError(await call(actor, rc, await ctx()), status, code);
    });

    it("anonymous → 401", async () => {
      await expectError(await call("anon", rc, await ctx()), 401, "unauthenticated");
    });

    it("the other organization's owner and key → 404", async () => {
      for (const a of ["xowner", "keyX"] as const) {
        await expectError(await call(a, rc, await ctx()), 404, "not_found");
      }
    });

    it("a key scoped to another project of the same organization → 404", async () => {
      await expectError(await call("keyP2", rc, await ctx()), 404, "not_found");
    });

    if (rc.write) {
      it("a read-only key → 403 read_only", async () => {
        await expectError(await call("keyRO", rc, await ctx()), 403, "read_only");
      });
    }
  });

  describe("own comment: the lowest that should pass is the author at reporter level", () => {
    it.each([
      ["rep", "PATCH", "body"],
      ["guest", "PATCH", "body"],
      ["rep", "DELETE", null],
      ["guest", "DELETE", null],
    ] as const)("%s %s on their own thread", async (author, method, field) => {
      const c = await thread(w, author);
      const res = await w.call(
        cred(author),
        method,
        `/comments/${c.commentId}`,
        field ? { [field]: "mine" } : undefined,
      );
      expect(res.status).toBe(method === "DELETE" ? 204 : 200);
    });

    it.each(["rep", "guest"] as const)("%s edits and deletes their own reply", async (author) => {
      const c = await thread(w, "mod");
      const r = await w.call(cred(author), "POST", `/comments/${c.commentId}/replies`, {
        body: "mine",
      });
      const replyId = ((await r.json()) as { reply: { id: string } }).reply.id;
      const path = `/comments/${c.commentId}/replies/${replyId}`;
      expect((await w.call(cred(author), "PATCH", path, { body: "edited" })).status).toBe(200);
      expect((await w.call(cred(author), "DELETE", path)).status).toBe(204);
    });

    it("the comment's author cannot edit a moderator's reply in their own thread", async () => {
      const c = await thread(w, "rep");
      const r = await w.call(w.users.mod, "POST", `/comments/${c.commentId}/replies`, {
        body: "staff",
      });
      const replyId = ((await r.json()) as { reply: { id: string } }).reply.id;
      await expectError(
        await w.call(w.users.rep, "PATCH", `/comments/${c.commentId}/replies/${replyId}`, {
          body: "x",
        }),
        403,
        "forbidden",
      );
    });
  });

  describe("nested ids under the wrong parent → 404", () => {
    it("a reply id under another thread", async () => {
      const a = await thread(w, "rep");
      const b = await thread(w, "rep");
      for (const method of ["PATCH", "DELETE"] as const) {
        await expectError(
          await w.call(
            w.users.mod,
            method,
            `/comments/${a.commentId}/replies/${b.replyId}`,
            method === "PATCH" ? { body: "x" } : undefined,
          ),
          404,
          "not_found",
        );
      }
    });

    it("path ids outside the id alphabet are 404 before any query", async () => {
      for (const path of ["/comments/a%00b", "/comments/x.y", "/projects/a%20b/comments"]) {
        await expectError(await w.call(w.users.owner, "GET", path), 404, "not_found");
      }
    });
  });

  it("the instance admin without membership reaches threads and is noted in the audit log", async () => {
    const res = await w.call(w.users.root, "GET", `/comments/${s.x1}`);
    expect(res.status).toBe(200);
    const patch = await w.call(w.users.root, "PATCH", `/comments/${s.x1}`, { status: "resolved" });
    expect(patch.status).toBe(200);
    const audit = await w.call(w.users.xowner, "GET", `/organizations/${w.O2}/audit`);
    const items = ((await audit.json()) as { items: { action: string; via: string }[] }).items;
    expect(items.some((i) => i.action === "instance.access" && i.via === "instance")).toBe(true);
  });
});

// Review M6: the instance admin moderating inside an organization they belong to acts through
// that role. A world of its own, so root's membership does not change the other tests.
describe.skipIf(!reachable)("the instance admin in their own organization (review M6)", () => {
  let w: World;
  let s: SeededComments;

  beforeAll(async () => {
    w = await createWorld();
    s = await seedComments(w);
    const { addMember } = await import("../../services/organizations");
    await addMember(w.t.db, w.O1, w.users.root.userId);
  }, 60_000);
  afterAll(() => w?.t.close());

  const auditOf = async (orgId: string, owner: Parameters<World["call"]>[0]) => {
    const res = await w.call(owner, "GET", `/organizations/${orgId}/audit?limit=100`);
    expect(res.status).toBe(200);
    return ((await res.json()) as { items: { action: string; via: string; actorId: string }[] })
      .items;
  };

  it("edits and deletes a reporter's comment via organization; no instance.access row", async () => {
    const patch = await w.call(w.users.root, "PATCH", `/comments/${s.rep}`, { body: "edited" });
    expect(patch.status).toBe(200);
    const status = await w.call(w.users.root, "PATCH", `/comments/${s.rep}`, {
      status: "resolved",
    });
    expect(status.status).toBe(200);
    const del = await w.call(w.users.root, "DELETE", `/comments/${s.guest}`);
    expect(del.status).toBe(204);
    const mine = (await auditOf(w.O1, w.users.owner)).filter(
      (i) => i.actorId === w.users.root.userId,
    );
    expect(mine.map((i) => i.action)).toEqual(
      expect.arrayContaining(["comment.edit", "comment.delete"]),
    );
    expect(mine.every((i) => i.via === "organization")).toBe(true);
    expect(mine.some((i) => i.action === "instance.access")).toBe(false);
  });

  it("in an organization they did not join it is still instance access, audit-logged", async () => {
    const patch = await w.call(w.users.root, "PATCH", `/comments/${s.x1}`, { body: "edited" });
    expect(patch.status).toBe(200);
    const items = (await auditOf(w.O2, w.users.xowner)).filter(
      (i) => i.actorId === w.users.root.userId,
    );
    expect(items.some((i) => i.action === "instance.access" && i.via === "instance")).toBe(true);
    expect(items.find((i) => i.action === "comment.edit")?.via).toBe("instance");
  });
});
