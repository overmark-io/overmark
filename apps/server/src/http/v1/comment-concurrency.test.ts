import type { AddressInfo } from "node:net";
import { connect } from "node:net";
import { schema } from "@overmark/db";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { resolveActor } from "../../auth/actor";
import { callerFor } from "../../permissions/authorize";
import { loadThread, manageDecision } from "../../services/comments/access";
import * as comments from "../../services/comments/comments";
import * as replies from "../../services/comments/replies";
import * as organizations from "../../services/organizations";
import * as projectMembers from "../../services/project-members";
import { createTestApp, type SignedIn, TEST_ORIGIN } from "../../test/harness";
import { insertProject, serviceDeps, userCaller } from "../../test/helpers";
import {
  COMMENT_DOMAINS,
  createWorld,
  postComment,
  seedComments,
  setVisibility,
  type World,
} from "../../test/world";
import { databaseReachable } from "../../test-db";
import { startServer } from "../server";

// Comments design part A tests 15 and 16, and the brief: removal unassigns and reports; a
// removal or demotion that lands while a write is in flight is refused; parallel replies keep
// the count and the activity order; removal racing assignment never leaves an assignment to
// someone without access; a small pool survives parallel creates.

const reachable = await databaseReachable();
const URL_P1 = (path = "/x") => `https://${COMMENT_DOMAINS.P1}${path}`;

async function assigneeOf(w: World, id: string): Promise<string | null> {
  const [row] = await w.t.db
    .select({ a: schema.comment.assigneeUserId })
    .from(schema.comment)
    .where(eq(schema.comment.id, id));
  return row?.a ?? null;
}

/** Raw HTTP/1.1 over a socket: send the head now, the body later (a "parked" request). */
function parkedRequest(
  port: number,
  method: string,
  path: string,
  headers: Record<string, string>,
  body: string,
) {
  const socket = connect(port, "127.0.0.1");
  let response = "";
  const done = new Promise<{ status: number; body: string }>((resolve, reject) => {
    socket.on("data", (chunk) => {
      response += chunk.toString("utf8");
    });
    socket.on("error", reject);
    socket.on("close", () => {
      const status = Number(/^HTTP\/1\.1 (\d{3})/.exec(response)?.[1] ?? 0);
      resolve({ status, body: response.slice(response.indexOf("\r\n\r\n") + 4) });
    });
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
    sendBody() {
      socket.write(body);
    },
    done,
  };
}

describe.skipIf(!reachable)("comments: removal and concurrency", () => {
  let w: World;

  beforeAll(async () => {
    w = await createWorld();
    await seedComments(w);
    await setVisibility(w, w.P1, "all");
  });
  afterAll(() => w?.t.close());

  let n = 0;
  const person = async (role: "admin" | "moderator" | "reporter" | null, org = false) => {
    const u = await w.t.user(`c-${++n}@x.test`, `Person ${n}`);
    if (role) {
      await w.t.db.insert(schema.projectMember).values({ projectId: w.P1, userId: u.userId, role });
    }
    if (org) await organizations.addMember(w.t.db, w.O1, u.userId);
    return u;
  };
  const thread = () => postComment(w, w.users.mod, w.P1, { body: "t", url: URL_P1() });
  const assign = (id: string, u: SignedIn) =>
    w.call(w.users.mod, "PATCH", `/comments/${id}`, { assigneeId: u.userId });

  describe("test 15: removal unassigns and reports threadsUnassigned", () => {
    it("removing a project member", async () => {
      const u = await person("reporter");
      const [a, b] = [await thread(), await thread()];
      await assign(a, u);
      await assign(b, u);
      const res = await w.call(w.users.padmin, "DELETE", `/projects/${w.P1}/members/${u.userId}`);
      expect(res.status).toBe(200);
      expect(
        ((await res.json()) as { removed: { threadsUnassigned: number } }).removed,
      ).toMatchObject({
        threadsUnassigned: 2,
      });
      expect(await assigneeOf(w, a)).toBeNull();
      expect(await assigneeOf(w, b)).toBeNull();
      const [audit] = await w.t.db
        .select()
        .from(schema.auditLog)
        .where(
          and(
            eq(schema.auditLog.action, "project_member.remove"),
            eq(schema.auditLog.targetId, u.userId),
          ),
        );
      expect(audit?.meta).toMatchObject({ threadsUnassigned: 2 });
    });

    it("leaving a project", async () => {
      const u = await person("moderator");
      const a = await thread();
      await assign(a, u);
      const res = await w.call(u, "DELETE", `/projects/${w.P1}/members/${u.userId}`);
      expect(
        ((await res.json()) as { removed: { threadsUnassigned: number } }).removed
          .threadsUnassigned,
      ).toBe(1);
      expect(await assigneeOf(w, a)).toBeNull();
    });

    it("removing an organization member unassigns across the organization's projects only", async () => {
      const u = await person(null, true);
      await w.t.db
        .insert(schema.projectMember)
        .values({ projectId: w.X1, userId: u.userId, role: "moderator" });
      const a = await thread();
      const b = await postComment(w, w.users.rep2, w.P2, {
        body: "p2",
        url: `https://${COMMENT_DOMAINS.P2}/`,
      });
      const x = await postComment(w, w.users.xowner, w.X1, {
        body: "x1",
        url: `https://${COMMENT_DOMAINS.X1}/`,
      });
      await assign(a, u);
      expect(
        (await w.call(w.users.owner, "PATCH", `/comments/${b}`, { assigneeId: u.userId })).status,
      ).toBe(200);
      expect(
        (await w.call(w.users.xowner, "PATCH", `/comments/${x}`, { assigneeId: u.userId })).status,
      ).toBe(200);
      const res = await w.call(
        w.users.owner,
        "DELETE",
        `/organizations/${w.O1}/members/${u.userId}`,
      );
      expect(res.status).toBe(200);
      expect(
        ((await res.json()) as { removed: { threadsUnassigned: number } }).removed
          .threadsUnassigned,
      ).toBe(2);
      expect(await assigneeOf(w, a)).toBeNull();
      expect(await assigneeOf(w, b)).toBeNull();
      expect(await assigneeOf(w, x)).toBe(u.userId);
      const [audit] = await w.t.db
        .select()
        .from(schema.auditLog)
        .where(
          and(eq(schema.auditLog.action, "member.remove"), eq(schema.auditLog.targetId, u.userId)),
        );
      expect(audit?.meta).toMatchObject({ threadsUnassigned: 2 });
    });

    it("leaving an organization", async () => {
      const u = await person(null, true);
      const a = await thread();
      await assign(a, u);
      const res = await w.call(u, "DELETE", `/organizations/${w.O1}/members/${u.userId}`);
      expect(res.status).toBe(200);
      expect(
        ((await res.json()) as { removed: { threadsUnassigned: number } }).removed
          .threadsUnassigned,
      ).toBe(1);
      expect(await assigneeOf(w, a)).toBeNull();
    });

    it("an organization admin who loses only a project row keeps assignments", async () => {
      const u = await person("reporter", true);
      const a = await thread();
      await assign(a, u);
      const res = await w.call(w.users.owner, "DELETE", `/projects/${w.P1}/members/${u.userId}`);
      expect(res.status).toBe(200);
      expect(
        ((await res.json()) as { removed: { threadsUnassigned: number } }).removed
          .threadsUnassigned,
      ).toBe(0);
      expect(await assigneeOf(w, a)).toBe(u.userId);
    });

    it("a demotion changes nothing: the assignment stays and visibility follows the role", async () => {
      await setVisibility(w, w.P1, "own");
      const u = await person("moderator");
      const a = await thread();
      const b = await thread();
      await assign(a, u);
      const res = await w.call(w.users.padmin, "PATCH", `/projects/${w.P1}/members/${u.userId}`, {
        role: "reporter",
      });
      expect(res.status).toBe(200);
      expect(await assigneeOf(w, a)).toBe(u.userId);
      expect((await w.call(u, "GET", `/comments/${a}`)).status).toBe(200);
      expect((await w.call(u, "GET", `/comments/${b}`)).status).toBe(404);
      await setVisibility(w, w.P1, "all");
    });

    it("comments and replies by the removed person stay with their name", async () => {
      const u = await person("reporter");
      const id = await postComment(w, u, w.P1, { body: "mine", url: URL_P1() });
      await w.call(u, "POST", `/comments/${id}/replies`, { body: "reply" });
      await w.call(w.users.padmin, "DELETE", `/projects/${w.P1}/members/${u.userId}`);
      const view = (await (await w.call(w.users.mod, "GET", `/comments/${id}`)).json()) as {
        comment: { author: { name: string } };
        replies: { author: { name: string } }[];
      };
      expect(view.comment.author.name).toBe(`Person ${n}`);
      expect(view.replies[0]?.author.name).toBe(`Person ${n}`);
      expect((await w.call(u, "GET", `/comments/${id}`)).status).toBe(404);
    });
  });

  describe("a removal or demotion landing while a write is in flight is refused", () => {
    /** Authorizes `u` for a manage write on `id` as the route would, before anything changes. */
    const authorizedAs = async (u: SignedIn, id: string) => {
      const resolved = await resolveActor(w.t, new Headers({ cookie: u.cookie }));
      const ra = { actor: resolved.actor, label: resolved.label, ip: null };
      const t = await loadThread(w.t.db, ra.actor, id);
      const decision = manageDecision(ra.actor, t.project.row, t.comment);
      if (!decision.allowed) throw new Error("not allowed before the change");
      return {
        caller: callerFor(ra, decision, w.t.config.billing),
        ids: { projectId: w.P1, commentId: id },
      };
    };

    it("removal from the project: update, delete, reply, reply edit and create all 404", async () => {
      const u = await person("moderator");
      const id = await thread();
      const r = (await (
        await w.call(u, "POST", `/comments/${id}/replies`, { body: "r" })
      ).json()) as {
        reply: { id: string };
      };
      const a = await authorizedAs(u, id);
      await projectMembers.remove(
        serviceDeps(w.t),
        userCaller(w.users.owner.userId),
        null,
        { organizationId: w.O1, projectId: w.P1 },
        u.userId,
      );
      await expect(
        comments.update(serviceDeps(w.t), a.caller, a.ids, { status: "resolved" }),
      ).rejects.toMatchObject({ code: "not_found" });
      await expect(comments.remove(serviceDeps(w.t), a.caller, a.ids)).rejects.toMatchObject({
        code: "not_found",
      });
      await expect(replies.create(serviceDeps(w.t), a.caller, a.ids, "late")).rejects.toMatchObject(
        {
          code: "not_found",
        },
      );
      await expect(
        replies.update(serviceDeps(w.t), a.caller, { ...a.ids, replyId: r.reply.id }, "late"),
      ).rejects.toMatchObject({ code: "not_found" });
      await expect(
        comments.create(
          { ...serviceDeps(w.t), plans: (await import("../../plans")).createPlans(w.t.config) },
          a.caller,
          { organizationId: w.O1, projectId: w.P1 },
          { body: "late", url: URL_P1() },
        ),
      ).rejects.toMatchObject({ code: "not_found" });
      const [row] = await w.t.db.select().from(schema.comment).where(eq(schema.comment.id, id));
      expect(row?.status).toBe("open");
      expect(row?.replyCount).toBe(1);
    });

    it("demotion from moderator to reporter: moderating another's thread is 403", async () => {
      const u = await person("moderator");
      const id = await thread();
      const a = await authorizedAs(u, id);
      await projectMembers.updateRole(
        w.t.db,
        userCaller(w.users.owner.userId),
        { allowed: true, via: "organization", role: "org_owner" },
        { organizationId: w.O1, projectId: w.P1 },
        u.userId,
        "reporter",
      );
      await expect(
        comments.update(serviceDeps(w.t), a.caller, a.ids, { status: "resolved" }),
      ).rejects.toMatchObject({ code: "forbidden" });
      await expect(comments.remove(serviceDeps(w.t), a.caller, a.ids)).rejects.toMatchObject({
        code: "forbidden",
      });
    });

    it("demotion in own mode: the thread becomes invisible, so the write is 404", async () => {
      await setVisibility(w, w.P1, "own");
      const u = await person("moderator");
      const id = await thread();
      const a = await authorizedAs(u, id);
      await projectMembers.updateRole(
        w.t.db,
        userCaller(w.users.owner.userId),
        { allowed: true, via: "organization", role: "org_owner" },
        { organizationId: w.O1, projectId: w.P1 },
        u.userId,
        "reporter",
      );
      await expect(
        comments.update(serviceDeps(w.t), a.caller, a.ids, { status: "resolved" }),
      ).rejects.toMatchObject({ code: "not_found" });
      await expect(replies.create(serviceDeps(w.t), a.caller, a.ids, "late")).rejects.toMatchObject(
        {
          code: "not_found",
        },
      );
      await setVisibility(w, w.P1, "all");
    });

    it("a guest revoked in between is 401; a deleted key is 401", async () => {
      const { joinGuest } = await import("../../test/world");
      const g = await joinGuest(w, w.P1, w.O1, "Late Guest");
      const id = await postComment(w, g.token, w.P1, { body: "g", url: URL_P1() });
      const resolved = await resolveActor(w.t, new Headers({ authorization: `Bearer ${g.token}` }));
      const ra = { actor: resolved.actor, label: resolved.label, ip: null };
      const t = await loadThread(w.t.db, ra.actor, id);
      const decision = manageDecision(ra.actor, t.project.row, t.comment);
      if (!decision.allowed) throw new Error("guest should manage own");
      const caller = callerFor(ra, decision, w.t.config.billing);
      await projectMembers.revokeGuest(
        serviceDeps(w.t),
        userCaller(w.users.owner.userId),
        { organizationId: w.O1, projectId: w.P1 },
        g.id,
      );
      await expect(
        comments.update(
          serviceDeps(w.t),
          caller,
          { projectId: w.P1, commentId: id },
          { body: "late" },
        ),
      ).rejects.toMatchObject({ code: "unauthenticated" });
    });

    describe("over a real socket: a write parked before its body, sent after the removal", () => {
      let port: number;
      let server: ReturnType<typeof startServer>;
      beforeAll(async () => {
        server = startServer(w.t.app.fetch, 0, () => {});
        await new Promise<void>((resolve) => server.once("listening", () => resolve()));
        port = (server.address() as AddressInfo).port;
      });
      afterAll(async () => {
        await new Promise<void>((resolve) => server.close(() => resolve()));
      });

      it("PATCH, reply and create by a removed moderator all answer 404 and change nothing", async () => {
        const u = await person("moderator");
        const id = await thread();
        const headers = {
          Cookie: u.cookie,
          Origin: TEST_ORIGIN,
          "Content-Type": "application/json",
        };
        const patch = parkedRequest(
          port,
          "PATCH",
          `/api/v1/comments/${id}`,
          headers,
          JSON.stringify({ status: "resolved" }),
        );
        const reply = parkedRequest(
          port,
          "POST",
          `/api/v1/comments/${id}/replies`,
          headers,
          JSON.stringify({ body: "late" }),
        );
        const create = parkedRequest(
          port,
          "POST",
          `/api/v1/projects/${w.P1}/comments`,
          headers,
          JSON.stringify({ body: "late", url: URL_P1() }),
        );
        await Promise.all([patch.sendHead(), reply.sendHead(), create.sendHead()]);
        const removed = await w.call(
          w.users.padmin,
          "DELETE",
          `/projects/${w.P1}/members/${u.userId}`,
        );
        expect(removed.status).toBe(200);
        patch.sendBody();
        reply.sendBody();
        create.sendBody();
        expect((await patch.done).status).toBe(404);
        expect((await reply.done).status).toBe(404);
        expect((await create.done).status).toBe(404);
        const [row] = await w.t.db.select().from(schema.comment).where(eq(schema.comment.id, id));
        expect(row).toMatchObject({ status: "open", replyCount: 0 });
      });

      it("a parked PATCH by a demoted moderator answers 403", async () => {
        const u = await person("moderator");
        const id = await thread();
        const headers = {
          Cookie: u.cookie,
          Origin: TEST_ORIGIN,
          "Content-Type": "application/json",
        };
        const patch = parkedRequest(
          port,
          "PATCH",
          `/api/v1/comments/${id}`,
          headers,
          JSON.stringify({ status: "resolved" }),
        );
        await patch.sendHead();
        const demoted = await w.call(
          w.users.padmin,
          "PATCH",
          `/projects/${w.P1}/members/${u.userId}`,
          { role: "reporter" },
        );
        expect(demoted.status).toBe(200);
        patch.sendBody();
        expect((await patch.done).status).toBe(403);
      });
    });
  });

  describe("test 16: concurrency", () => {
    /** Starts `run` after 0–30 ms depending on the round, so both orders of the race occur. */
    const later = <T>(round: number, run: () => Promise<T>) =>
      new Promise<T>((resolve, reject) => {
        setTimeout(() => run().then(resolve, reject), (round % 4) * 10);
      });
    const outcomes: number[] = [];

    afterAll(() => {
      // Both outcomes must have happened, or the race was not exercised.
      expect(outcomes).toContain(200);
      expect(outcomes).toContain(400);
    });

    it("20 parallel replies leave reply_count = 20 and strictly increasing last_activity_at", async () => {
      const id = await thread();
      const pairs = await Promise.all(
        Array.from({ length: 20 }, (_, i) =>
          w
            .call(i % 2 ? w.users.rep : w.keys.rw, "POST", `/comments/${id}/replies`, {
              body: `r${i}`,
            })
            .then(async (r) => {
              expect(r.status).toBe(201);
              const body = (await r.json()) as {
                comment: { lastActivityAt: string; replyCount: number };
              };
              return [body.comment.replyCount, body.comment.lastActivityAt] as const;
            }),
        ),
      );
      const [row] = await w.t.db.select().from(schema.comment).where(eq(schema.comment.id, id));
      expect(row?.replyCount).toBe(20);
      // Each response was produced under the row lock: ordered by count, times strictly rise.
      const sorted = [...pairs].sort((a, b) => a[0] - b[0]);
      expect(sorted.map((p) => p[0])).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
      for (let i = 1; i < sorted.length; i++) {
        const [prev, next] = [sorted[i - 1]?.[1] ?? "", sorted[i]?.[1] ?? ""];
        expect(next > prev, `${prev} < ${next}`).toBe(true);
      }
    });

    it("removal racing assignment never leaves an assignment to someone without access (20 rounds)", async () => {
      for (let round = 0; round < 20; round++) {
        const u = await person("reporter");
        const id = await thread();
        const [assigned, removed] = await Promise.all([
          assign(id, u),
          later(round, () =>
            w.call(w.users.padmin, "DELETE", `/projects/${w.P1}/members/${u.userId}`),
          ),
        ]);
        outcomes.push(assigned.status);
        expect([200, 400]).toContain(assigned.status);
        expect(removed.status).toBe(200);
        const a = await assigneeOf(w, id);
        if (a !== null)
          throw new Error(`round ${round}: assigned to a removed person (${assigned.status})`);
      }
    }, 60_000);

    it("organization removal racing assignment across projects (20 rounds)", async () => {
      for (let round = 0; round < 20; round++) {
        const u = await person(null, true);
        const id = await thread();
        const [assigned, removed] = await Promise.all([
          assign(id, u),
          later(round, () =>
            w.call(w.users.owner, "DELETE", `/organizations/${w.O1}/members/${u.userId}`),
          ),
        ]);
        outcomes.push(assigned.status);
        expect([200, 400]).toContain(assigned.status);
        expect(removed.status).toBe(200);
        expect(await assigneeOf(w, id)).toBeNull();
      }
    }, 60_000);

    it("parallel status changes, edits and replies on one thread all answer and never deadlock", async () => {
      const id = await thread();
      const ops = Array.from({ length: 30 }, (_, i) => {
        if (i % 3 === 0)
          return w.call(w.users.mod, "PATCH", `/comments/${id}`, {
            status: i % 2 ? "resolved" : "open",
          });
        if (i % 3 === 1)
          return w.call(w.keys.rw, "PATCH", `/comments/${id}`, {
            body: `edit ${i}`,
            assigneeId: w.users.rep.userId,
          });
        return w.call(w.users.rep, "POST", `/comments/${id}/replies`, { body: `r${i}` });
      });
      const statuses = (await Promise.all(ops)).map((r) => r.status);
      for (const s of statuses) expect([200, 201]).toContain(s);
    });
  });
});

describe.skipIf(!reachable)("pool of 4: 12 parallel creates complete", () => {
  it("every create answers 201 and health stays 200", async () => {
    const t = await createTestApp({ openSignup: true, poolMax: 4, guardTransactions: false });
    try {
      const owner = await t.user("owner@x.test");
      const org = (
        await organizations.create(t.db, userCaller(owner.userId), { name: "C" }, owner.userId)
      ).id;
      const p = await insertProject(t.db, org, "Pool");
      await t.db
        .update(schema.project)
        .set({ allowedDomains: ["pool.test"] })
        .where(eq(schema.project.id, p));
      const statuses = await Promise.all(
        Array.from({ length: 12 }, (_, i) =>
          t
            .request(`/api/v1/projects/${p}/comments`, {
              method: "POST",
              headers: {
                "content-type": "application/json",
                cookie: owner.cookie,
                origin: TEST_ORIGIN,
              },
              body: JSON.stringify({ body: `c${i}`, url: "https://pool.test/" }),
            })
            .then((r) => r.status),
        ),
      );
      expect(statuses).toEqual(Array(12).fill(201));
      expect((await t.request("/api/health")).status).toBe(200);
    } finally {
      await t.close();
    }
  }, 30_000);
});
