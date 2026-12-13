import { newId, schema } from "@overmark/db";
import { apiErrorSchema, type Comment, type Person, type Reply } from "@overmark/shared";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { DomainEvent } from "../../events";
import {
  COMMENT_DOMAINS,
  createWorld,
  guestRef,
  joinGuest,
  mentionOf,
  postComment,
  recordEvents,
  type SeededComments,
  seedComments,
  setAccess,
  setVisibility,
  userRef,
  type World,
} from "../../test/world";
import { databaseReachable } from "../../test-db";

// Comments design part B tests 2–5: mentions on create, reply and edit; who can mention and the
// people list; follow reasons; read state. Plus the brief: a mention grants access to exactly
// that thread and nothing else, and mentioning someone without project access does nothing.

const reachable = await databaseReachable();
const URL_P1 = (path = "/m") => `https://${COMMENT_DOMAINS.P1}${path}`;
const EMAILS = /[a-z0-9._-]+@x\.test/i;

async function json<T>(res: Response): Promise<T> {
  return (await res.json()) as T;
}

describe.skipIf(!reachable)("mentions, follows and read state", () => {
  let w: World;
  let s: SeededComments;
  let events: DomainEvent[];

  beforeAll(async () => {
    w = await createWorld();
    s = await seedComments(w);
    events = recordEvents(w);
  });
  afterAll(() => w?.t.close());
  beforeEach(() => {
    events.length = 0;
  });

  const mentionRows = (commentId: string) =>
    w.t.db
      .select({ type: schema.mention.personType, id: schema.mention.personId })
      .from(schema.mention)
      .where(eq(schema.mention.commentId, commentId));

  const followers = (commentId: string) =>
    w.t.db
      .select({
        type: schema.commentFollower.personType,
        id: schema.commentFollower.personId,
        reason: schema.commentFollower.reason,
      })
      .from(schema.commentFollower)
      .where(eq(schema.commentFollower.commentId, commentId));

  const fresh = (cred: Parameters<World["call"]>[0], body: string) =>
    postComment(w, cred, w.P1, { body, url: URL_P1() });

  describe("test 2: mentions on create, reply and edit", () => {
    beforeAll(() => setVisibility(w, w.P1, "own"));

    it("stores rows for a comment and a reply, and returns the people (never the writer)", async () => {
      const res = await w.call(w.users.mod, "POST", `/projects/${w.P1}/comments`, {
        body: `hi ${mentionOf(userRef(w.users.rep))} ${mentionOf(userRef(w.users.mod))}`,
        url: URL_P1(),
      });
      expect(res.status).toBe(201);
      const { comment } = await json<{ comment: Comment }>(res);
      expect(comment.mentions).toEqual([
        { type: "user", id: w.users.rep.userId, name: "Reporter", staff: false },
      ]);
      expect(await mentionRows(comment.id)).toEqual([{ type: "user", id: w.users.rep.userId }]);
      const r = await w.call(w.users.mod, "POST", `/comments/${comment.id}/replies`, {
        body: `and ${mentionOf(guestRef(w.guests.p1))}`,
      });
      expect(r.status).toBe(201);
      const { reply } = await json<{ reply: Reply }>(r);
      expect(reply.mentions.map((p) => p.id)).toEqual([w.guests.p1.id]);
      const [row] = await w.t.db
        .select({ replyId: schema.mention.replyId })
        .from(schema.mention)
        .where(
          and(eq(schema.mention.commentId, comment.id), eq(schema.mention.personType, "guest")),
        );
      expect(row?.replyId).toBe(reply.id);
    });

    it("unknown, foreign-project and random ids all give the same 400", async () => {
      const bodies: Record<string, unknown>[] = [];
      for (const ref of [
        userRef(w.users.stranger),
        userRef(w.users.xowner),
        userRef(w.users.rep2), // P2 reporter: same organization, other project
        guestRef(w.guests.p2),
        guestRef(w.guests.x1),
        { type: "user" as const, id: newId() },
        { type: "guest" as const, id: newId() },
      ]) {
        const res = await w.call(w.users.mod, "POST", `/projects/${w.P1}/comments`, {
          body: `x ${mentionOf(ref)}`,
          url: URL_P1(),
        });
        expect(res.status).toBe(400);
        const err = apiErrorSchema.parse(await res.json()).error;
        expect(err.details?.mentions).toEqual([mentionOf(ref)]);
        bodies.push({ ...err, details: { ...err.details, mentions: undefined } });
      }
      expect(new Set(bodies.map((b) => JSON.stringify(b))).size).toBe(1);
    });

    it("more than 20 distinct people → 400; 20 is fine", async () => {
      const many = Array.from({ length: 21 }, () => mentionOf({ type: "user", id: newId() }));
      const res = await w.call(w.users.mod, "POST", `/projects/${w.P1}/comments`, {
        body: many.join(" "),
        url: URL_P1(),
      });
      expect(res.status).toBe(400);
      // The same person 30 times is one mention.
      const same = Array.from({ length: 30 }, () => mentionOf(userRef(w.users.rep))).join(" ");
      expect(
        (
          await w.call(w.users.mod, "POST", `/projects/${w.P1}/comments`, {
            body: same,
            url: URL_P1(),
          })
        ).status,
      ).toBe(201);
    });

    it("an edit that removes a mention removes the row and, in own mode, the reader's access", async () => {
      await setVisibility(w, w.P1, "own");
      const id = await fresh(w.users.mod, `look ${mentionOf(userRef(w.users.rep))}`);
      expect((await w.call(w.users.rep, "GET", `/comments/${id}`)).status).toBe(200);
      const edit = await w.call(w.users.mod, "PATCH", `/comments/${id}`, { body: "look again" });
      expect(edit.status).toBe(200);
      expect(await mentionRows(id)).toEqual([]);
      expect((await w.call(w.users.rep, "GET", `/comments/${id}`)).status).toBe(404);
    });

    it("an edit that keeps a mention does not emit a second comment.mentioned for them", async () => {
      const id = await fresh(w.users.mod, `a ${mentionOf(userRef(w.users.rep))}`);
      expect(events.filter((e) => e.type === "comment.mentioned")).toHaveLength(1);
      events.length = 0;
      await w.call(w.users.mod, "PATCH", `/comments/${id}`, {
        body: `b ${mentionOf(userRef(w.users.rep))} ${mentionOf(userRef(w.users.padmin))}`,
      });
      const m = events.filter((e) => e.type === "comment.mentioned");
      expect(m).toHaveLength(1);
      expect(m[0]).toMatchObject({ mentioned: [userRef(w.users.padmin)] });
      events.length = 0;
      // Remove and re-add: the re-added person is newly mentioned again; the kept one is not.
      await w.call(w.users.mod, "PATCH", `/comments/${id}`, {
        body: `c ${mentionOf(userRef(w.users.padmin))}`,
      });
      expect(events.filter((e) => e.type === "comment.mentioned")).toHaveLength(0);
      await w.call(w.users.mod, "PATCH", `/comments/${id}`, {
        body: `d ${mentionOf(userRef(w.users.padmin))} ${mentionOf(userRef(w.users.rep))}`,
      });
      const again = events.filter((e) => e.type === "comment.mentioned");
      expect(again).toHaveLength(1);
      expect(again[0]).toMatchObject({ mentioned: [userRef(w.users.rep)] });
    });

    it("reply edits sync that reply's rows only", async () => {
      const id = await fresh(w.users.mod, `top ${mentionOf(userRef(w.users.rep))}`);
      const r = await json<{ reply: Reply }>(
        await w.call(w.users.mod, "POST", `/comments/${id}/replies`, {
          body: `r ${mentionOf(userRef(w.users.padmin))}`,
        }),
      );
      await w.call(w.users.mod, "PATCH", `/comments/${id}/replies/${r.reply.id}`, {
        body: "r edited",
      });
      expect(await mentionRows(id)).toEqual([{ type: "user", id: w.users.rep.userId }]);
    });
  });

  describe("test 3: who can mention; people equals the validation set", () => {
    const listed = async (cred: Parameters<World["call"]>[0], projectId = w.P1) => {
      const res = await w.call(cred, "GET", `/projects/${projectId}/people`);
      expect(res.status).toBe(200);
      const text = await res.text();
      expect(text).not.toMatch(EMAILS);
      return (JSON.parse(text) as { people: Person[] }).people;
    };
    const key = (p: { type: string; id: string }) => `${p.type}:${p.id}`;

    const p1Staff = () =>
      [w.users.owner, w.users.orgAdmin, w.users.padmin, w.users.mod].map((u) => key(userRef(u)));

    it("own mode: a reporter and an invited guest see and may mention staff only", async () => {
      await setVisibility(w, w.P1, "own");
      for (const cred of [w.users.rep, w.guests.p1.token]) {
        const people = await listed(cred);
        expect(people.map(key).sort()).toEqual(p1Staff().sort());
        expect(people.every((p) => p.staff)).toBe(true);
        // A non-staff person is refused, a staff person accepted.
        const bad = await w.call(cred, "POST", `/projects/${w.P1}/comments`, {
          body: mentionOf(cred === w.users.rep ? guestRef(w.guests.p1) : userRef(w.users.rep)),
          url: URL_P1(),
        });
        expect(bad.status).toBe(400);
        expect(
          (
            await w.call(cred, "POST", `/projects/${w.P1}/comments`, {
              body: mentionOf(userRef(w.users.mod)),
              url: URL_P1(),
            })
          ).status,
        ).toBe(201);
      }
    });

    it("all mode: everyone listed (users with a role, unrevoked invited guests)", async () => {
      await setVisibility(w, w.P1, "all");
      const people = await listed(w.users.rep);
      const keys = people.map(key);
      for (const u of [w.users.owner, w.users.orgAdmin, w.users.padmin, w.users.mod, w.users.rep]) {
        expect(keys).toContain(key(userRef(u)));
      }
      expect(keys).toContain(key(guestRef(w.guests.p1)));
      for (const u of [w.users.root, w.users.stranger, w.users.rep2, w.users.xowner]) {
        expect(keys).not.toContain(key(userRef(u)));
      }
      expect(keys).not.toContain(key(guestRef(w.guests.p2)));
      expect(
        (
          await w.call(w.users.rep, "POST", `/projects/${w.P1}/comments`, {
            body: mentionOf(guestRef(w.guests.p1)),
            url: URL_P1(),
          })
        ).status,
      ).toBe(201);
    });

    it("for every actor, each listed person can be mentioned and nobody else", async () => {
      for (const visibility of ["own", "all"] as const) {
        await setVisibility(w, w.P1, visibility);
        const everyone = [
          ...Object.values(w.users).map(userRef),
          ...Object.values(w.guests).map(guestRef),
        ];
        for (const cred of [
          w.users.owner,
          w.users.padmin,
          w.users.mod,
          w.users.rep,
          w.guests.p1.token,
          w.keys.rw,
        ]) {
          const people = new Set((await listed(cred)).map(key));
          for (const ref of everyone) {
            const res = await w.call(cred, "POST", `/projects/${w.P1}/comments`, {
              body: `p ${mentionOf(ref)}`,
              url: URL_P1(),
            });
            const self =
              (typeof cred === "string" &&
                cred === w.guests.p1.token &&
                ref.id === w.guests.p1.id) ||
              (typeof cred !== "string" && ref.id === cred.userId);
            const expected = people.has(key(ref)) || self ? 201 : 400;
            expect(res.status, `${visibility} ${key(ref)}`).toBe(expected);
          }
        }
      }
    });

    it("a revoked guest is no longer listed nor mentionable", async () => {
      await setVisibility(w, w.P1, "all");
      const g = await joinGuest(w, w.P1, w.O1, "Soon Gone");
      expect((await listed(w.users.mod)).map(key)).toContain(key(guestRef(g)));
      expect(
        (await w.call(w.users.padmin, "DELETE", `/projects/${w.P1}/guests/${g.id}`)).status,
      ).toBe(204);
      expect((await listed(w.users.mod)).map(key)).not.toContain(key(guestRef(g)));
      const res = await w.call(w.users.mod, "POST", `/projects/${w.P1}/comments`, {
        body: mentionOf(guestRef(g)),
        url: URL_P1(),
      });
      expect(res.status).toBe(400);
    });

    it("a public guest sees nobody, cannot mention, and is never listed", async () => {
      await setAccess(w, w.P1, { whoCanComment: "anyone" });
      await setVisibility(w, w.P1, "all");
      try {
        const [pub] = await w.t.db
          .insert(schema.projectGuest)
          .values({
            id: newId(),
            projectId: w.P1,
            name: "Public Pat",
            tokenHash: `test-${newId()}`,
            selfRegistered: true,
          })
          .returning();
        if (!pub) throw new Error("insert failed");
        expect((await listed(w.users.mod)).map(key)).not.toContain(`guest:${pub.id}`);
        const res = await w.call(w.users.mod, "POST", `/projects/${w.P1}/comments`, {
          body: mentionOf({ type: "guest", id: pub.id }),
          url: URL_P1(),
        });
        expect(res.status).toBe(400);
      } finally {
        await setAccess(w, w.P1, { whoCanComment: "invited" });
      }
    });

    it("the response never contains an email of any fixture user", async () => {
      await setVisibility(w, w.P1, "all");
      const id = await fresh(
        w.users.mod,
        `${mentionOf(userRef(w.users.rep))} ${mentionOf(userRef(w.users.owner))}`,
      );
      for (const cred of [w.users.rep, w.guests.p1.token, w.keys.rw, w.users.mod]) {
        for (const path of [
          `/comments/${id}`,
          `/projects/${w.P1}/comments`,
          "/inbox?list=mentions",
        ]) {
          const res = await w.call(cred, "GET", path);
          if (res.status === 403) continue; // keys have no inbox
          expect(await res.text()).not.toMatch(EMAILS);
        }
      }
    });
  });

  describe("brief: a mention grants exactly that thread", () => {
    it("own mode: a mentioned reporter sees that thread and no other, in no other project", async () => {
      await setVisibility(w, w.P1, "own");
      await setVisibility(w, w.P2, "own");
      const before = await json<{ items: Comment[] }>(
        await w.call(w.users.rep, "GET", `/projects/${w.P1}/comments?limit=100`),
      );
      const a = await fresh(w.users.mod, `see this ${mentionOf(userRef(w.users.rep))}`);
      const b = await fresh(w.users.mod, "not this");
      const after = await json<{ items: Comment[] }>(
        await w.call(w.users.rep, "GET", `/projects/${w.P1}/comments?limit=100`),
      );
      expect(after.items.map((c) => c.id).sort()).toEqual(
        [...before.items.map((c) => c.id), a].sort(),
      );
      expect((await w.call(w.users.rep, "GET", `/comments/${b}`)).status).toBe(404);
      // The mention row for rep inside P2's thread gives nothing: rep has no access to P2.
      const { insertMention } = await import("../../test/world");
      await insertMention(w, s.p2, userRef(w.users.rep));
      expect((await w.call(w.users.rep, "GET", `/comments/${s.p2}`)).status).toBe(404);
      const inbox = await json<{ items: Comment[] }>(
        await w.call(w.users.rep, "GET", "/inbox?list=mentions&limit=100"),
      );
      expect(inbox.items.map((c) => c.id)).not.toContain(s.p2);
      expect(inbox.items.map((c) => c.id)).toContain(a);
    });

    it("mentioning someone without project access does nothing (400, no rows, no event)", async () => {
      await setVisibility(w, w.P1, "all");
      events.length = 0;
      const res = await w.call(w.users.mod, "POST", `/projects/${w.P1}/comments`, {
        body: `${mentionOf(userRef(w.users.stranger))} hello`,
        url: URL_P1("/nobody"),
      });
      expect(res.status).toBe(400);
      expect(events).toEqual([]);
      const rows = await w.t.db
        .select()
        .from(schema.mention)
        .where(eq(schema.mention.personId, w.users.stranger.userId));
      expect(rows).toEqual([]);
      const strangerInbox = await w.call(w.users.stranger, "GET", "/inbox?list=mentions");
      expect(strangerInbox.status).toBe(200);
      expect((await json<{ items: Comment[] }>(strangerInbox)).items).toEqual([]);
    });

    it("own mode: a reporter learns no non-staff name through a thread's mentions", async () => {
      await setVisibility(w, w.P1, "own");
      const id = await fresh(
        w.users.mod,
        `${mentionOf(userRef(w.users.rep))} ${mentionOf(guestRef(w.guests.p1))}`,
      );
      const { comment } = await json<{ comment: Comment }>(
        await w.call(w.users.rep, "GET", `/comments/${id}`),
      );
      // Rep sees themself (mentioned) but not the guest, who is not in rep's people.
      expect(comment.mentions.map((p) => p.id)).toEqual([w.users.rep.userId]);
      expect(JSON.stringify(comment)).not.toContain("Gina");
    });
  });

  describe("test 4: follow reasons", () => {
    beforeAll(() => setVisibility(w, w.P1, "all"));

    it("author, reply, mention and assigned each create one row with that reason", async () => {
      const id = await fresh(w.users.rep, `${mentionOf(userRef(w.users.padmin))}`);
      await w.call(w.users.mod, "POST", `/comments/${id}/replies`, { body: "on it" });
      await w.call(w.users.mod, "PATCH", `/comments/${id}`, {
        assigneeId: w.users.orgAdmin.userId,
      });
      const rows = await followers(id);
      expect(rows.sort((a, b) => a.id.localeCompare(b.id))).toEqual(
        [
          { type: "user", id: w.users.rep.userId, reason: "author" },
          { type: "user", id: w.users.padmin.userId, reason: "mention" },
          { type: "user", id: w.users.mod.userId, reason: "reply" },
          { type: "user", id: w.users.orgAdmin.userId, reason: "assigned" },
        ].sort((a, b) => a.id.localeCompare(b.id)),
      );
    });

    it("the first reason stays", async () => {
      const id = await fresh(w.users.rep, "mine");
      await w.call(w.users.rep, "POST", `/comments/${id}/replies`, { body: "me again" });
      await w.call(w.users.mod, "PATCH", `/comments/${id}`, { assigneeId: w.users.rep.userId });
      await w.call(w.users.rep, "PUT", `/comments/${id}/follow`);
      expect(await followers(id)).toEqual([
        { type: "user", id: w.users.rep.userId, reason: "author" },
      ]);
    });

    it("manual follow and unfollow; unfollow then reply follows again", async () => {
      const id = await fresh(w.users.mod, "follow me");
      const f = await w.call(w.guests.p1.token, "PUT", `/comments/${id}/follow`);
      expect(f.status).toBe(200);
      expect(await f.json()).toEqual({ following: true });
      expect(
        (
          await json<{ comment: Comment }>(
            await w.call(w.guests.p1.token, "GET", `/comments/${id}`),
          )
        ).comment.following,
      ).toBe(true);
      expect((await followers(id)).find((r) => r.id === w.guests.p1.id)?.reason).toBe("manual");
      const u = await w.call(w.guests.p1.token, "DELETE", `/comments/${id}/follow`);
      expect(await u.json()).toEqual({ following: false });
      expect((await followers(id)).find((r) => r.id === w.guests.p1.id)).toBeUndefined();
      await w.call(w.guests.p1.token, "POST", `/comments/${id}/replies`, { body: "back" });
      expect((await followers(id)).find((r) => r.id === w.guests.p1.id)?.reason).toBe("reply");
    });

    it("keys get 403 on follow, unfollow and read, and never a row", async () => {
      const id = await fresh(w.keys.rw, "by key");
      for (const [method, path] of [
        ["PUT", `/comments/${id}/follow`],
        ["DELETE", `/comments/${id}/follow`],
        ["POST", `/comments/${id}/read`],
      ] as const) {
        const res = await w.call(w.keys.rw, method, path, method === "POST" ? {} : undefined);
        expect(res.status, `${method} ${path}`).toBe(403);
      }
      await w.call(w.keys.rw, "POST", `/comments/${id}/replies`, { body: "key reply" });
      expect(await followers(id)).toEqual([]);
      const view = await json<{ comment: Comment }>(
        await w.call(w.keys.rw, "GET", `/comments/${id}`),
      );
      expect(view.comment.unread).toBeNull();
      expect(view.comment.following).toBeNull();
      expect((await w.call(w.keys.rw, "GET", "/inbox?list=mine")).status).toBe(403);
      expect((await w.call(w.keys.rw, "GET", "/inbox/counts")).status).toBe(403);
    });

    it("a reader without visibility cannot follow: same 404 as a missing thread", async () => {
      await setVisibility(w, w.P1, "own");
      const hidden = await w.call(w.users.rep, "PUT", `/comments/${s.mod}/follow`);
      const missing = await w.call(w.users.rep, "PUT", `/comments/${newId()}/follow`);
      expect(hidden.status).toBe(404);
      expect(await hidden.json()).toEqual(await missing.json());
      await setVisibility(w, w.P1, "all");
    });
  });

  describe("test 5: read state", () => {
    beforeAll(() => setVisibility(w, w.P1, "all"));

    const view = async (cred: Parameters<World["call"]>[0], id: string) =>
      (await json<{ comment: Comment }>(await w.call(cred, "GET", `/comments/${id}`))).comment;

    it("own activity is never unread for the writer; another's reply makes it unread", async () => {
      const id = await fresh(w.users.rep, "read me");
      expect((await view(w.users.rep, id)).unread).toBe(false);
      await w.call(w.users.rep, "POST", `/comments/${id}/replies`, { body: "self" });
      await w.call(w.users.rep, "PATCH", `/comments/${id}`, { status: "in_progress" });
      expect((await view(w.users.rep, id)).unread).toBe(false);
      await w.call(w.users.mod, "POST", `/comments/${id}/replies`, { body: "other" });
      expect((await view(w.users.rep, id)).unread).toBe(true);
      // GET does not mark read.
      expect((await view(w.users.rep, id)).unread).toBe(true);
      const read = await w.call(w.users.rep, "POST", `/comments/${id}/read`, {});
      expect(read.status).toBe(200);
      const body = await json<{ unread: boolean; lastReadAt: string }>(read);
      expect(body.unread).toBe(false);
      expect(body.lastReadAt).toMatch(/\.\d{6}Z$/);
      expect((await view(w.users.rep, id)).unread).toBe(false);
    });

    it("upTo older than a newer reply leaves it unread", async () => {
      const id = await fresh(w.users.rep, "upTo");
      await w.call(w.users.mod, "POST", `/comments/${id}/replies`, { body: "one" });
      const shown = (await view(w.users.rep, id)).lastActivityAt;
      await w.call(w.users.mod, "POST", `/comments/${id}/replies`, { body: "two" });
      const res = await w.call(w.users.rep, "POST", `/comments/${id}/read`, { upTo: shown });
      expect(res.status).toBe(200);
      expect((await json<{ unread: boolean }>(res)).unread).toBe(true);
      expect((await view(w.users.rep, id)).unread).toBe(true);
      // Marking with the current activity time reads it; an older upTo never moves it back.
      const latest = (await view(w.users.rep, id)).lastActivityAt;
      await w.call(w.users.rep, "POST", `/comments/${id}/read`, { upTo: latest });
      expect((await view(w.users.rep, id)).unread).toBe(false);
      await w.call(w.users.rep, "POST", `/comments/${id}/read`, { upTo: shown });
      expect((await view(w.users.rep, id)).unread).toBe(false);
    });

    it("upTo in the future is clamped to now", async () => {
      const id = await fresh(w.users.rep, "future");
      const res = await w.call(w.users.rep, "POST", `/comments/${id}/read`, {
        upTo: "2999-01-01T00:00:00.000000Z",
      });
      const { lastReadAt } = await json<{ lastReadAt: string }>(res);
      expect(Date.parse(lastReadAt)).toBeLessThan(Date.now() + 60_000);
      await w.call(w.users.mod, "POST", `/comments/${id}/replies`, { body: "later" });
      expect((await view(w.users.rep, id)).unread).toBe(true);
    });

    it.each([
      "yesterday",
      "2026-13-01T00:00:00Z",
      "2026-02-30T00:00:00Z",
      "0000-01-01T00:00:00Z",
      "2026-01-01T00:00:00.1234567Z",
      "2026-01-01",
    ])("malformed upTo %s → 400", async (upTo) => {
      const id = await fresh(w.users.rep, "bad upTo");
      expect((await w.call(w.users.rep, "POST", `/comments/${id}/read`, { upTo })).status).toBe(
        400,
      );
    });

    it("a guest's read state is their own", async () => {
      const id = await fresh(w.users.mod, "guest read");
      expect((await view(w.guests.p1.token, id)).unread).toBe(true);
      await w.call(w.guests.p1.token, "POST", `/comments/${id}/read`, {});
      expect((await view(w.guests.p1.token, id)).unread).toBe(false);
      expect((await view(w.users.rep, id)).unread).toBe(true);
    });
  });
});
