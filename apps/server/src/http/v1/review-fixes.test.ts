import { Writable } from "node:stream";
import { schema } from "@overmark/db";
import {
  apiErrorSchema,
  type Comment,
  type CommentDetail,
  type Reply,
  type WidgetSession,
} from "@overmark/shared";
import { and, eq } from "drizzle-orm";
import { pino } from "pino";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TEST_RATE_LIMITS } from "../../test/harness";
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

// The behaviour findings of the comments review (.xano/docs/2026-11-16-comments-review.md),
// each reproduced as the review did it: M1, M4, L1, L2, L3, L4, L8 (callers), L9, L10 and the
// rendering section's `nosniff`.

const reachable = await databaseReachable();
const SHOP = `https://${COMMENT_DOMAINS.P1}`;
const URL_P1 = (path = "/r") => `${SHOP}${path}`;

async function json<T>(res: Response): Promise<T> {
  return (await res.json()) as T;
}

async function errorOf(res: Response) {
  return apiErrorSchema.parse(await res.json()).error;
}

describe.skipIf(!reachable)("comments review fixes", () => {
  let w: World;
  let s: SeededComments;
  let pk: string;

  beforeAll(async () => {
    w = await createWorld();
    s = await seedComments(w);
    pk = await publicKeyOf(w, w.P1);
  });
  afterAll(() => w?.t.close());

  const auditRows = (action: string, targetId: string) =>
    w.t.db
      .select()
      .from(schema.auditLog)
      .where(and(eq(schema.auditLog.action, action), eq(schema.auditLog.targetId, targetId)));

  describe("M1: the assignee is held to the people rule", () => {
    beforeAll(() => setVisibility(w, w.P1, "own"));

    /** A refused assignee answers exactly as an unknown id does. */
    async function refusedLikeUnknown(
      cred: Parameters<World["call"]>[0],
      commentId: string,
      assigneeId: string,
    ) {
      const refused = await w.call(cred, "PATCH", `/comments/${commentId}`, { assigneeId });
      expect(refused.status).toBe(400);
      const unknown = await w.call(cred, "PATCH", `/comments/${commentId}`, {
        assigneeId: "NoSuchUserId0000000000",
      });
      expect(unknown.status).toBe(400);
      expect(await refused.json()).toEqual(await unknown.json());
    }

    it("a reporter in own mode cannot assign a fellow reporter, and the thread stays hidden from them", async () => {
      await w.t.db
        .insert(schema.projectMember)
        .values({ projectId: w.P1, userId: w.users.rep2.userId, role: "reporter" })
        .onConflictDoNothing();
      try {
        const own = await postComment(w, w.users.rep, w.P1, { body: "mine", url: URL_P1() });
        await refusedLikeUnknown(w.users.rep, own, w.users.rep2.userId);
        expect((await w.call(w.users.rep2, "GET", `/comments/${own}`)).status).toBe(404);
        // Staff can be assigned (they are on the reporter's people list).
        const ok = await w.call(w.users.rep, "PATCH", `/comments/${own}`, {
          assigneeId: w.users.mod.userId,
        });
        expect(ok.status).toBe(200);
        expect((await json<{ comment: Comment }>(ok)).comment.assignee?.name).toBe("Moderator");
      } finally {
        await w.t.db
          .delete(schema.projectMember)
          .where(
            and(
              eq(schema.projectMember.projectId, w.P1),
              eq(schema.projectMember.userId, w.users.rep2.userId),
            ),
          );
      }
    });

    it("an invited guest in own mode cannot assign the reporter whose token a staff body carries", async () => {
      const body = `ask ${mentionOf(guestRef(w.guests.p1))} and ${mentionOf(userRef(w.users.rep))}`;
      const staffThread = await postComment(w, w.users.mod, w.P1, { body, url: URL_P1() });
      const seen = await json<{ comment: Comment }>(
        await w.call(w.guests.p1.token, "GET", `/comments/${staffThread}`),
      );
      expect(seen.comment.mentions.map((p) => p.name)).toEqual(["Gina"]);
      expect(seen.comment.body).toContain(w.users.rep.userId);
      const own = await postComment(w, w.guests.p1.token, w.P1, { body: "g", url: URL_P1() });
      await refusedLikeUnknown(w.guests.p1.token, own, w.users.rep.userId);
      const [row] = await w.t.db
        .select({ assignee: schema.comment.assigneeUserId })
        .from(schema.comment)
        .where(eq(schema.comment.id, own));
      expect(row?.assignee).toBeNull();
    });

    it("a public guest cannot assign at all, not even staff who replied, nor unassign", async () => {
      await setAccess(w, w.P1, { whoCanComment: "anyone" });
      try {
        const session = await json<WidgetSession>(
          await widgetCall(w, pk, SHOP, null, "POST", "/session", { name: "Visitor" }),
        );
        const token = session.token as string;
        const created = await widgetCall(w, pk, SHOP, token, "POST", "/comments", {
          body: "hello",
          url: URL_P1("/pub"),
        });
        expect(created.status).toBe(201);
        const id = (await json<{ comment: Comment }>(created)).comment.id;
        await w.call(w.users.mod, "POST", `/comments/${id}/replies`, { body: "hi" });
        for (const assigneeId of [w.users.mod.userId, w.users.owner.userId]) {
          const res = await widgetCall(w, pk, SHOP, token, "PATCH", `/comments/${id}`, {
            assigneeId,
          });
          expect(res.status).toBe(400);
        }
        const followers = await w.t.db
          .select()
          .from(schema.commentFollower)
          .where(
            and(
              eq(schema.commentFollower.commentId, id),
              eq(schema.commentFollower.reason, "assigned"),
            ),
          );
        expect(followers).toEqual([]);
        // Staff assign; the public guest cannot take it away either.
        expect(
          (
            await w.call(w.users.mod, "PATCH", `/comments/${id}`, {
              assigneeId: w.users.mod.userId,
            })
          ).status,
        ).toBe(200);
        const unassign = await widgetCall(w, pk, SHOP, token, "PATCH", `/comments/${id}`, {
          assigneeId: null,
        });
        expect(unassign.status).toBe(403);
      } finally {
        await setAccess(w, w.P1, { whoCanComment: "invited" });
      }
    });

    it("staff and API keys keep today's set (any user with a role, reporters included)", async () => {
      const t1 = await postComment(w, w.users.rep, w.P1, { body: "s", url: URL_P1() });
      const byMod = await w.call(w.users.mod, "PATCH", `/comments/${t1}`, {
        assigneeId: w.users.rep.userId,
      });
      expect(byMod.status).toBe(200);
      const byKey = await w.call(w.keys.rw, "PATCH", `/comments/${t1}`, {
        assigneeId: w.users.orgAdmin.userId,
      });
      expect(byKey.status).toBe(200);
      // A guest is never assignable, also not by staff.
      await refusedLikeUnknown(w.users.mod, t1, w.guests.p1.id);
      await refusedLikeUnknown(w.users.mod, t1, w.users.stranger.userId);
    });

    it("in all mode a reporter may assign anyone listed, as they may mention them", async () => {
      await setVisibility(w, w.P1, "all");
      try {
        const own = await postComment(w, w.users.rep, w.P1, { body: "all", url: URL_P1() });
        const res = await w.call(w.users.rep, "PATCH", `/comments/${own}`, {
          assigneeId: w.users.padmin.userId,
        });
        expect(res.status).toBe(200);
      } finally {
        await setVisibility(w, w.P1, "own");
      }
    });
  });

  describe("M4: an edit validates only the mentions it adds", () => {
    beforeAll(() => setVisibility(w, w.P1, "own"));

    it("a reporter can fix a typo in their comment that staff mentioned another reporter in", async () => {
      await w.t.db
        .insert(schema.projectMember)
        .values({ projectId: w.P1, userId: w.users.rep2.userId, role: "reporter" })
        .onConflictDoNothing();
      try {
        const own = await postComment(w, w.users.rep, w.P1, { body: "teh button", url: URL_P1() });
        const token = mentionOf(userRef(w.users.rep2));
        const byMod = await w.call(w.users.mod, "PATCH", `/comments/${own}`, {
          body: `teh button cc ${token}`,
        });
        expect(byMod.status).toBe(200);
        const fixed = await w.call(w.users.rep, "PATCH", `/comments/${own}`, {
          body: `the button (typo fixed) cc ${token}`,
        });
        expect(fixed.status).toBe(200);
        const rows = await w.t.db
          .select({ id: schema.mention.personId })
          .from(schema.mention)
          .where(eq(schema.mention.commentId, own));
        expect(rows).toEqual([{ id: w.users.rep2.userId }]);
        // Adding a new mention the reporter could not make is still refused.
        const added = await w.call(w.users.rep, "PATCH", `/comments/${own}`, {
          body: `the button cc ${token} ${mentionOf(guestRef(w.guests.p1))}`,
        });
        expect(added.status).toBe(400);
        expect((await errorOf(added)).details?.mentions).toEqual([
          mentionOf(guestRef(w.guests.p1)),
        ]);
      } finally {
        await w.t.db
          .delete(schema.projectMember)
          .where(
            and(
              eq(schema.projectMember.projectId, w.P1),
              eq(schema.projectMember.userId, w.users.rep2.userId),
            ),
          );
      }
    });

    it("a moderator can edit a comment and a reply that mention a revoked guest", async () => {
      const g = await joinGuest(w, w.P1, w.O1, "Leaving Guest");
      const token = mentionOf(guestRef(g));
      const id = await postComment(w, w.users.mod, w.P1, { body: `for ${token}`, url: URL_P1() });
      const r = await w.call(w.users.mod, "POST", `/comments/${id}/replies`, {
        body: `re ${token}`,
      });
      const reply = (await json<{ reply: Reply }>(r)).reply;
      const revoke = await w.call(w.users.padmin, "DELETE", `/projects/${w.P1}/guests/${g.id}`);
      expect(revoke.status).toBe(204);
      const edit = await w.call(w.users.mod, "PATCH", `/comments/${id}`, {
        body: `for ${token} (edited)`,
      });
      expect(edit.status).toBe(200);
      const editReply = await w.call(w.users.mod, "PATCH", `/comments/${id}/replies/${reply.id}`, {
        body: `re ${token} (edited)`,
      });
      expect(editReply.status).toBe(200);
      // Re-adding the token after removing it is a new mention and is refused.
      expect(
        (await w.call(w.users.mod, "PATCH", `/comments/${id}`, { body: "for nobody" })).status,
      ).toBe(200);
      const again = await w.call(w.users.mod, "PATCH", `/comments/${id}`, { body: `for ${token}` });
      expect(again.status).toBe(400);
    });
  });

  describe("L2: an edit by someone else names the editor", () => {
    it("audit row comment.edit and editedBy in the response; none for the author's own edit", async () => {
      const id = await postComment(w, w.users.rep, w.P1, { body: "rep's words", url: URL_P1() });
      const own = await w.call(w.users.rep, "PATCH", `/comments/${id}`, { body: "rep's words!" });
      const ownView = (await json<{ comment: CommentDetail }>(own)).comment;
      expect(ownView.editedBy).toEqual({ type: "user", id: w.users.rep.userId, name: "Reporter" });
      expect(await auditRows("comment.edit", id)).toHaveLength(0);

      const res = await w.call(w.users.mod, "PATCH", `/comments/${id}`, {
        body: "words the reporter never wrote",
      });
      expect(res.status).toBe(200);
      const { comment } = await json<{ comment: CommentDetail }>(res);
      expect(comment.author.name).toBe("Reporter");
      expect(comment.editedBy).toEqual({ type: "user", id: w.users.mod.userId, name: "Moderator" });
      const rows = await auditRows("comment.edit", id);
      expect(rows).toHaveLength(1);
      expect(rows[0]?.actorId).toBe(w.users.mod.userId);
      expect(rows[0]?.meta).toEqual({
        commentId: id,
        authorType: "user",
        authorId: w.users.rep.userId,
      });
      expect(JSON.stringify(rows[0])).not.toContain("never wrote");
      // GET shows it too, and an API key edit is attributed to the key.
      const byKey = await w.call(w.keys.rw, "PATCH", `/comments/${id}`, { body: "by key" });
      expect((await json<{ comment: Comment }>(byKey)).comment.editedBy).toMatchObject({
        type: "api_key",
        name: "rw",
      });
      expect(await auditRows("comment.edit", id)).toHaveLength(2);
    });

    it("reply.edit for a reply, with editedBy", async () => {
      const id = s.rep;
      const r = await w.call(w.users.rep, "POST", `/comments/${id}/replies`, { body: "rep reply" });
      expect(r.status).toBe(201);
      const replyId = (await json<{ reply: Reply }>(r)).reply.id;
      const res = await w.call(w.users.mod, "PATCH", `/comments/${id}/replies/${replyId}`, {
        body: "changed",
      });
      expect((await json<{ reply: Reply }>(res)).reply.editedBy?.name).toBe("Moderator");
      const rows = await auditRows("reply.edit", replyId);
      expect(rows.map((row) => row.meta)).toEqual([
        { commentId: id, replyId, authorType: "user", authorId: w.users.rep.userId },
      ]);
    });
  });

  describe("L3: deleting a thread that holds other people's replies", () => {
    it("an invited guest may, and it is audited with the reply count", async () => {
      await setVisibility(w, w.P1, "own");
      const id = await postComment(w, w.guests.p1.token, w.P1, { body: "g", url: URL_P1() });
      await w.call(w.users.mod, "POST", `/comments/${id}/replies`, { body: "1" });
      await w.call(w.users.mod, "POST", `/comments/${id}/replies`, { body: "2" });
      await w.call(w.guests.p1.token, "POST", `/comments/${id}/replies`, { body: "mine" });
      expect((await w.call(w.guests.p1.token, "DELETE", `/comments/${id}`)).status).toBe(204);
      const rows = await auditRows("comment.delete", id);
      expect(rows.map((row) => row.meta)).toEqual([
        {
          commentId: id,
          authorType: "guest",
          authorId: w.guests.p1.id,
          replyCount: 3,
          repliesByOthers: 2,
        },
      ]);
    });

    it("a public guest gets 403 and the thread stays; without others' replies it may delete", async () => {
      await setAccess(w, w.P1, { whoCanComment: "anyone" });
      try {
        const session = await json<WidgetSession>(
          await widgetCall(w, pk, SHOP, null, "POST", "/session", { name: "Drive-by" }),
        );
        const token = session.token as string;
        const mk = async () =>
          (
            await json<{ comment: Comment }>(
              await widgetCall(w, pk, SHOP, token, "POST", "/comments", {
                body: "x",
                url: URL_P1("/pub"),
              }),
            )
          ).comment.id;
        const withReply = await mk();
        await w.call(w.users.mod, "POST", `/comments/${withReply}/replies`, { body: "answer" });
        const res = await widgetCall(w, pk, SHOP, token, "DELETE", `/comments/${withReply}`);
        expect(res.status).toBe(403);
        expect((await w.call(w.users.mod, "GET", `/comments/${withReply}`)).status).toBe(200);
        const alone = await mk();
        await widgetCall(w, pk, SHOP, token, "POST", `/comments/${alone}/replies`, { body: "me" });
        expect((await widgetCall(w, pk, SHOP, token, "DELETE", `/comments/${alone}`)).status).toBe(
          204,
        );
        expect(await auditRows("comment.delete", alone)).toHaveLength(0);
      } finally {
        await setAccess(w, w.P1, { whoCanComment: "invited" });
      }
    });
  });

  describe("L4 and nosniff: headers", () => {
    it("every widget response varies on Origin, also without an Origin header", async () => {
      const sameOrigin = await widgetCall(w, pk, null, null, "GET", "/config", undefined, {
        "sec-fetch-site": "same-origin",
      });
      expect(sameOrigin.status).toBe(200);
      expect(sameOrigin.headers.get("cache-control")).toContain("public");
      expect(sameOrigin.headers.get("vary") ?? "").toMatch(/\bOrigin\b/);
      expect(sameOrigin.headers.get("access-control-allow-origin")).toBeNull();
      for (const res of [
        await widgetCall(w, pk, SHOP, null, "GET", "/config"),
        await widgetCall(w, pk, "https://evil.test", null, "GET", "/config"),
        await widgetCall(w, pk, null, null, "GET", "/config"),
        await widgetCall(w, pk, SHOP, null, "OPTIONS", "/comments"),
        await widgetCall(w, pk, "https://evil.test", null, "OPTIONS", "/comments"),
        await widgetCall(w, "pk_NoSuchKey0000000000", SHOP, null, "GET", "/config"),
        await widgetCall(w, pk, SHOP, null, "GET", "/inbox/counts"),
      ]) {
        expect(res.headers.get("vary") ?? "", String(res.status)).toMatch(/\bOrigin\b/);
      }
    });

    it("every API response carries X-Content-Type-Options: nosniff", async () => {
      const responses = [
        await w.call(w.users.mod, "GET", `/comments/${s.mod}`, undefined, { accept: "text/html" }),
        await w.call(null, "GET", `/comments/${s.mod}`),
        await w.call(w.users.mod, "GET", "/comments/NoSuchComment0000"),
        await w.call(w.users.mod, "POST", `/projects/${w.P1}/comments`, { body: "" }),
        await widgetCall(w, pk, SHOP, null, "GET", "/config"),
        await widgetCall(w, pk, SHOP, null, "OPTIONS", "/comments"),
        await w.t.request("/api/health"),
        await w.t.request("/api/auth/get-session"),
        await w.t.request("/api/v1/nope"),
      ];
      for (const res of responses) {
        expect(res.headers.get("x-content-type-options"), `${res.url} ${res.status}`).toBe(
          "nosniff",
        );
      }
    });
  });

  describe("L8: every caller of the domain check honours the scheme", () => {
    const at = (origin: string) => ({ origin });

    it("widget CORS: http and another port are refused for a bare entry", async () => {
      for (const origin of ["http://shop.test", "https://shop.test:444"]) {
        const res = await widgetCall(w, pk, origin, null, "GET", "/config");
        expect(res.status, origin).toBe(403);
        expect(res.headers.get("access-control-allow-origin")).toBeNull();
      }
      expect((await widgetCall(w, pk, SHOP, null, "GET", "/config")).status).toBe(200);
    });

    it("comment pages: an http page URL on the allowed host is refused, REST and widget", async () => {
      const rest = await w.call(w.users.mod, "POST", `/projects/${w.P1}/comments`, {
        body: "x",
        url: "http://shop.test/a",
      });
      expect(rest.status).toBe(400);
      const widget = await widgetCall(w, pk, SHOP, w.guests.p1.token, "POST", "/comments", {
        body: "x",
        url: "http://shop.test/a",
      });
      expect(widget.status).toBe(400);
    });

    it("guest invites (REST and widget session) refuse an http Origin", async () => {
      const tok = () =>
        insertInvite(w.t.db, { organizationId: w.O1, projectId: w.P1, role: "reporter" });
      const rest = await w.call(
        null,
        "POST",
        "/invites/guest",
        { token: await tok(), name: "H" },
        at("http://shop.test"),
      );
      expect(rest.status).toBe(403);
      expect((await errorOf(rest)).code).toBe("origin_not_allowed");
      const ok = await w.call(
        null,
        "POST",
        "/invites/guest",
        { token: await tok(), name: "S" },
        at(SHOP),
      );
      expect(ok.status).toBe(201);
      const widget = await widgetCall(w, pk, "http://shop.test", null, "POST", "/session", {
        inviteToken: await tok(),
        name: "W",
      });
      expect(widget.status).toBe(403);
    });

    it("an entry with a scheme and port allows exactly that origin", async () => {
      await w.call(w.users.padmin, "PATCH", `/projects/${w.P1}`, {
        allowedDomains: [COMMENT_DOMAINS.P1, "http://staging.shop.test:8080", "localhost"],
      });
      try {
        const staging = "http://staging.shop.test:8080";
        expect((await widgetCall(w, pk, staging, null, "GET", "/config")).status).toBe(200);
        expect(
          (await widgetCall(w, pk, "https://staging.shop.test:8080", null, "GET", "/config"))
            .status,
        ).toBe(403);
        expect(
          (await widgetCall(w, pk, "http://staging.shop.test", null, "GET", "/config")).status,
        ).toBe(403);
        expect(
          (await widgetCall(w, pk, "http://localhost:5173", null, "GET", "/config")).status,
        ).toBe(200);
        const created = await widgetCall(w, pk, staging, w.guests.p1.token, "POST", "/comments", {
          body: "from staging",
          url: `${staging}/page`,
        });
        expect(created.status).toBe(201);
        // An entry with a path or another scheme is refused when saving.
        for (const bad of ["ftp://shop.test", "https://shop.test/x"]) {
          const res = await w.call(w.users.padmin, "PATCH", `/projects/${w.P1}`, {
            allowedDomains: [bad],
          });
          expect(res.status, bad).toBe(400);
        }
      } finally {
        await w.call(w.users.padmin, "PATCH", `/projects/${w.P1}`, {
          allowedDomains: [COMMENT_DOMAINS.P1],
        });
      }
    });
  });

  describe("L9: mentions of people who left", () => {
    it("staff see the name of a removed member; a reporter does not", async () => {
      await setVisibility(w, w.P1, "all");
      const leaver = await w.t.user("leaver@x.test", "Leaving Member");
      await w.t.db
        .insert(schema.projectMember)
        .values({ projectId: w.P1, userId: leaver.userId, role: "reporter" });
      const id = await postComment(w, w.users.mod, w.P1, {
        body: `cc ${mentionOf(userRef(leaver))}`,
        url: URL_P1(),
      });
      const removed = await w.call(
        w.users.padmin,
        "DELETE",
        `/projects/${w.P1}/members/${leaver.userId}`,
      );
      expect(removed.status).toBe(200);
      const staff = await json<{ comment: Comment }>(
        await w.call(w.users.mod, "GET", `/comments/${id}`),
      );
      expect(staff.comment.mentions).toEqual([
        { type: "user", id: leaver.userId, name: "Leaving Member", staff: false },
      ]);
      const list = await json<{ items: Comment[] }>(
        await w.call(w.users.padmin, "GET", `/projects/${w.P1}/comments?limit=100`),
      );
      expect(list.items.find((c) => c.id === id)?.mentions.map((p) => p.name)).toEqual([
        "Leaving Member",
      ]);
      await setVisibility(w, w.P1, "own");
      await w.t.db
        .insert(schema.mention)
        .values({ id: `m-${id}`, commentId: id, personType: "user", personId: w.users.rep.userId });
      const rep = await json<{ comment: Comment }>(
        await w.call(w.users.rep, "GET", `/comments/${id}`),
      );
      expect(rep.comment.mentions.map((p) => p.id)).toEqual([w.users.rep.userId]);
    });
  });
});

describe.skipIf(!reachable)("L1: public budgets count successes only", () => {
  const limits = (over: Partial<RateLimits>): RateLimits => ({ ...TEST_RATE_LIMITS, ...over });
  let w: World;
  let pk: string;

  beforeAll(async () => {
    w = await createWorld();
    await seedComments(w);
    pk = await publicKeyOf(w, w.P1);
  });
  afterAll(() => w?.t.close());

  const from = (ip: string) => ({ "x-forwarded-for": ip });

  it("failed captchas from many addresses do not use up widgetGuestsProject", async () => {
    await setAccess(w, w.P1, { whoCanComment: "anyone", captcha: true });
    let answer = false;
    const captcha: Captcha = {
      provider: "test",
      siteKey: "site",
      async verify() {
        return answer;
      },
    };
    const t = w.t.rebuild({
      captcha,
      env: { TRUSTED_PROXY_HOPS: "1" },
      rateLimits: limits({
        widgetGuestsProject: { max: 2, windowMs: 60_000 },
        widgetSessionIp: { max: 2, windowMs: 60_000 },
      }),
    });
    for (let i = 0; i < 6; i++) {
      const res = await widgetCall(
        { t },
        pk,
        SHOP,
        null,
        "POST",
        "/session",
        { name: "Bot", captchaToken: "nope" },
        from(`198.51.100.${i}`),
      );
      expect(res.status).toBe(403);
      expect((await errorOf(res)).code).toBe("captcha_required");
    }
    // The cheap per-address limit still bounds one address's failed attempts.
    await widgetCall(
      { t },
      pk,
      SHOP,
      null,
      "POST",
      "/session",
      { name: "Bot", captchaToken: "nope" },
      from("203.0.113.9"),
    );
    await widgetCall(
      { t },
      pk,
      SHOP,
      null,
      "POST",
      "/session",
      { name: "Bot", captchaToken: "nope" },
      from("203.0.113.9"),
    );
    const third = await widgetCall(
      { t },
      pk,
      SHOP,
      null,
      "POST",
      "/session",
      { name: "Bot", captchaToken: "nope" },
      from("203.0.113.9"),
    );
    expect(third.status).toBe(429);
    // Real visitors still get in: two pass, the third is over the project budget.
    answer = true;
    for (const ip of ["192.0.2.1", "192.0.2.2"]) {
      const res = await widgetCall(
        { t },
        pk,
        SHOP,
        null,
        "POST",
        "/session",
        { name: "Real", captchaToken: "ok" },
        from(ip),
      );
      expect(res.status, ip).toBe(201);
    }
    const over = await widgetCall(
      { t },
      pk,
      SHOP,
      null,
      "POST",
      "/session",
      { name: "Real", captchaToken: "ok" },
      from("192.0.2.3"),
    );
    expect(over.status).toBe(429);
    await setAccess(w, w.P1, { whoCanComment: "invited", captcha: false });
  });

  it("refused public writes (unknown thread, invalid body, forbidden) do not use up publicWritesProject", async () => {
    await setAccess(w, w.P1, { whoCanComment: "anyone" });
    const t = w.t.rebuild({
      env: { TRUSTED_PROXY_HOPS: "1" },
      rateLimits: limits({ publicWritesProject: { max: 2, windowMs: 60_000 } }),
    });
    const x = { t };
    const session = await json<WidgetSession>(
      await widgetCall(x, pk, SHOP, null, "POST", "/session", { name: "pv" }, from("192.0.2.50")),
    );
    const token = session.token as string;
    for (let i = 0; i < 5; i++) {
      expect(
        (
          await widgetCall(x, pk, SHOP, token, "POST", "/comments/NoSuchThread00000/replies", {
            body: "r",
          })
        ).status,
      ).toBe(404);
      expect(
        (
          await widgetCall(x, pk, SHOP, token, "POST", "/comments", {
            body: `x ${mentionOf(userRef(w.users.mod))}`,
            url: `${SHOP}/p`,
          })
        ).status,
      ).toBe(400);
      expect(
        (
          await widgetCall(x, pk, SHOP, token, "POST", "/comments", {
            body: "x",
            url: "https://foreign.test/p",
          })
        ).status,
      ).toBe(400);
    }
    const first = await widgetCall(x, pk, SHOP, token, "POST", "/comments", {
      body: "1",
      url: `${SHOP}/p`,
    });
    expect(first.status).toBe(201);
    const id = (await json<{ comment: Comment }>(first)).comment.id;
    expect(
      (await widgetCall(x, pk, SHOP, token, "POST", `/comments/${id}/replies`, { body: "2" }))
        .status,
    ).toBe(201);
    const third = await widgetCall(x, pk, SHOP, token, "POST", `/comments/${id}/replies`, {
      body: "3",
    });
    expect(third.status).toBe(429);
    // The write that went over the budget was rolled back.
    const [row] = await w.t.db
      .select({ n: schema.comment.replyCount })
      .from(schema.comment)
      .where(eq(schema.comment.id, id));
    expect(row?.n).toBe(1);
    await setAccess(w, w.P1, { whoCanComment: "invited" });
  });
});

describe.skipIf(!reachable)(
  "L10: an API key over its own rate limit is not logged as an error",
  () => {
    it("logs below error level", async () => {
      const lines: string[] = [];
      const stream = new Writable({
        write(chunk, _enc, done) {
          lines.push(String(chunk));
          done();
        },
      });
      const w = await createWorld({ logger: pino({ level: "debug" }, stream) });
      try {
        await w.t.db
          .update(schema.apikey)
          .set({ rateLimitMax: 1, rateLimitTimeWindow: 60_000, requestCount: 0 })
          .where(eq(schema.apikey.id, w.keyIds.rw));
        const statuses: number[] = [];
        for (let i = 0; i < 3; i++) {
          statuses.push((await w.call(w.keys.rw, "GET", `/projects/${w.P1}`)).status);
        }
        expect(statuses).toContain(429);
        const auth = lines
          .map((l) => JSON.parse(l) as { level: number; msg: string; component?: string })
          .filter((l) => l.component === "auth" && l.msg.includes("API key"));
        expect(auth.length).toBeGreaterThan(0);
        for (const l of auth) expect(l.level, l.msg).toBeLessThan(50);
      } finally {
        await w.t.close();
      }
    });

    it("logs a wrong or expired key below error level too", async () => {
      const lines: string[] = [];
      const stream = new Writable({
        write(chunk, _enc, done) {
          lines.push(String(chunk));
          done();
        },
      });
      const w = await createWorld({ logger: pino({ level: "debug" }, stream) });
      try {
        expect((await w.call("omk_not_a_real_key", "GET", `/projects/${w.P1}`)).status).toBe(401);
        await w.t.db
          .update(schema.apikey)
          .set({ expiresAt: new Date(Date.now() - 1000) })
          .where(eq(schema.apikey.id, w.keyIds.rw));
        expect((await w.call(w.keys.rw, "GET", `/projects/${w.P1}`)).status).toBe(401);
        const auth = lines
          .map((l) => JSON.parse(l) as { level: number; msg: string; component?: string })
          .filter((l) => l.component === "auth" && l.msg.includes("API key"));
        expect(auth.length).toBeGreaterThan(0);
        for (const l of auth) expect(l.level, l.msg).toBeLessThan(50);
      } finally {
        await w.t.close();
      }
    });
  },
);
