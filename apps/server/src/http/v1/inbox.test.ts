import { newId, schema } from "@overmark/db";
import type { Comment, InboxCounts, Person } from "@overmark/shared";
import { eq, inArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { insertProject } from "../../test/helpers";
import {
  COMMENT_DOMAINS,
  createWorld,
  guestRef,
  insertMention,
  joinGuest,
  mentionOf,
  postComment,
  type SeededComments,
  seedComments,
  setVisibility,
  userRef,
  type World,
} from "../../test/world";
import { databaseReachable } from "../../test-db";

// Comments design part B tests 6 and 7 (inbox lists, counts and cursor), and the brief: the
// inbox, unread counts, follower state and mention autocomplete never reveal a thread, a person
// or an email outside the caller's visibility, for every role and actor type and both
// reporter-visibility settings.

const reachable = await databaseReachable();
const URL_P1 = (path = "/i") => `https://${COMMENT_DOMAINS.P1}${path}`;
const EMAILS = /[a-z0-9._-]+@x\.test/i;

async function json<T>(res: Response): Promise<T> {
  return (await res.json()) as T;
}

type Cred = Parameters<World["call"]>[0];

describe.skipIf(!reachable)("inbox", () => {
  let w: World;
  let s: SeededComments;

  beforeAll(async () => {
    w = await createWorld();
    s = await seedComments(w);
  });
  afterAll(() => w?.t.close());

  const inbox = async (cred: Cred, query: string) => {
    const res = await w.call(cred, "GET", `/inbox?${query}`);
    expect(res.status, query).toBe(200);
    const text = await res.text();
    expect(text).not.toMatch(EMAILS);
    return JSON.parse(text) as { items: Comment[]; nextCursor: string | null };
  };
  const ids = async (cred: Cred, query: string) =>
    (await inbox(cred, `${query}&limit=100`)).items.map((c) => c.id);
  const counts = async (cred: Cred, query = "") => {
    const res = await w.call(cred, "GET", `/inbox/counts${query}`);
    expect(res.status).toBe(200);
    return json<InboxCounts>(res);
  };

  describe("test 6: lists for user, guest and assignee", () => {
    let t: {
      byRep: string;
      byGuest: string;
      assigned: string;
      mentionsRep: string;
      followed: string;
    };

    beforeAll(async () => {
      await setVisibility(w, w.P1, "all");
      const mk = (cred: Cred, body: string) => postComment(w, cred, w.P1, { body, url: URL_P1() });
      t = {
        byRep: await mk(w.users.rep, "rep wrote"),
        byGuest: await mk(w.guests.p1.token, "guest wrote"),
        assigned: await mk(w.users.mod, "assigned to rep"),
        mentionsRep: await mk(
          w.users.mod,
          `ping ${mentionOf(userRef(w.users.rep))} ${mentionOf(guestRef(w.guests.p1))}`,
        ),
        followed: await mk(w.users.mod, "followed by hand"),
      };
      await w.call(w.users.mod, "PATCH", `/comments/${t.assigned}`, {
        assigneeId: w.users.rep.userId,
      });
      await w.call(w.users.rep, "PUT", `/comments/${t.followed}/follow`);
      await w.call(w.guests.p1.token, "PUT", `/comments/${t.followed}/follow`);
    });

    it("mine: written by or assigned to me", async () => {
      const rep = await ids(w.users.rep, "list=mine");
      expect(rep).toEqual(expect.arrayContaining([t.byRep, t.assigned, s.rep]));
      expect(rep).not.toContain(t.byGuest);
      expect(rep).not.toContain(t.followed);
      const guest = await ids(w.guests.p1.token, "list=mine");
      expect(guest.sort()).toEqual([t.byGuest, s.guest].sort());
    });

    it("following: every followed thread (author, assigned, mention, manual)", async () => {
      const rep = await ids(w.users.rep, "list=following");
      expect(rep).toEqual(
        expect.arrayContaining([t.byRep, t.assigned, t.mentionsRep, t.followed, s.rep]),
      );
      expect(rep).not.toContain(t.byGuest);
      const guest = await ids(w.guests.p1.token, "list=following");
      expect(guest.sort()).toEqual([t.byGuest, t.mentionsRep, t.followed, s.guest].sort());
    });

    it("mentions: threads mentioning me", async () => {
      expect(await ids(w.users.rep, "list=mentions")).toEqual([t.mentionsRep]);
      expect(await ids(w.guests.p1.token, "list=mentions")).toEqual([t.mentionsRep]);
      expect(await ids(w.users.mod, "list=mentions")).toEqual([]);
    });

    it("ordered by last activity; unread=true filters; counts match", async () => {
      await w.call(w.users.mod, "POST", `/comments/${t.byRep}/replies`, { body: "bump" });
      const mine = await ids(w.users.rep, "list=mine");
      expect(mine[0]).toBe(t.byRep);
      const unread = await ids(w.users.rep, "list=following&unread=true");
      expect(unread).toEqual(expect.arrayContaining([t.byRep, t.assigned, t.mentionsRep]));
      expect(unread).not.toContain(s.rep); // own thread, no activity by others
      const c = await counts(w.users.rep);
      expect(c.mine).toBe((await ids(w.users.rep, "list=mine&unread=true")).length);
      expect(c.following).toBe(unread.length);
      expect(c.mentions).toBe(1);
      const union = new Set([
        ...(await ids(w.users.rep, "list=mine&unread=true")),
        ...unread,
        ...(await ids(w.users.rep, "list=mentions&unread=true")),
      ]);
      expect(c.total).toBe(union.size);
      await w.call(w.users.rep, "POST", `/comments/${t.mentionsRep}/read`, {});
      expect((await counts(w.users.rep)).mentions).toBe(0);
      expect(await ids(w.users.rep, "list=mentions&unread=true")).toEqual([]);
      expect(await ids(w.users.rep, "list=mentions")).toEqual([t.mentionsRep]);
    });

    it("one project and across projects", async () => {
      // rep2 has threads on P2 only; give the owner a thread on P1 and P2 each.
      const p1 = await postComment(w, w.users.owner, w.P1, { body: "o1", url: URL_P1() });
      const p2 = await postComment(w, w.users.owner, w.P2, {
        body: "o2",
        url: `https://${COMMENT_DOMAINS.P2}/x`,
      });
      const all = await ids(w.users.owner, "list=mine");
      expect(all).toEqual(expect.arrayContaining([p1, p2]));
      expect(await ids(w.users.owner, `list=mine&projectId=${w.P1}`)).not.toContain(p2);
      expect(await ids(w.users.owner, `list=mine&projectId=${w.P2}`)).toEqual([p2]);
      const c1 = await counts(w.users.owner, `?projectId=${w.P2}`);
      expect(c1).toEqual({ mine: 0, following: 0, mentions: 0, total: 0 });
      // Another organization's project id: 404, like every project route.
      expect(
        (await w.call(w.users.owner, "GET", `/inbox?list=mine&projectId=${w.X1}`)).status,
      ).toBe(404);
      // A guest's projectId of another project: 404.
      expect(
        (await w.call(w.guests.p1.token, "GET", `/inbox?list=mine&projectId=${w.P2}`)).status,
      ).toBe(404);
    });

    it("the instance admin's inbox covers only their own memberships", async () => {
      expect(await ids(w.users.root, "list=following")).toEqual([]);
      expect(await counts(w.users.root)).toEqual({ mine: 0, following: 0, mentions: 0, total: 0 });
    });

    it("a project the user lost access to disappears", async () => {
      const u = await w.t.user(`gone-${newId()}@x.test`, "Gone Soon");
      await w.t.db
        .insert(schema.projectMember)
        .values({ projectId: w.P1, userId: u.userId, role: "reporter" });
      const id = await postComment(w, u, w.P1, { body: "mine", url: URL_P1() });
      await w.call(w.users.mod, "POST", `/comments/${id}/replies`, { body: "unread for u" });
      expect(await ids(u, "list=mine")).toEqual([id]);
      expect((await counts(u)).mine).toBe(1);
      await w.call(w.users.padmin, "DELETE", `/projects/${w.P1}/members/${u.userId}`);
      expect(await ids(u, "list=mine")).toEqual([]);
      expect(await counts(u)).toEqual({ mine: 0, following: 0, mentions: 0, total: 0 });
    });

    it("a setting change to own hides a thread from lists and counts though its follower row stays", async () => {
      await setVisibility(w, w.P1, "all");
      const id = await postComment(w, w.users.mod, w.P1, { body: "followed", url: URL_P1() });
      await w.call(w.users.rep, "PUT", `/comments/${id}/follow`);
      await w.call(w.users.mod, "POST", `/comments/${id}/replies`, { body: "news" });
      expect(await ids(w.users.rep, "list=following")).toContain(id);
      expect(await ids(w.users.rep, "list=following&unread=true")).toContain(id);
      await setVisibility(w, w.P1, "own");
      expect(await ids(w.users.rep, "list=following")).not.toContain(id);
      const unread = await ids(w.users.rep, "list=following&unread=true");
      expect(unread).not.toContain(id);
      expect((await counts(w.users.rep)).following).toBe(unread.length);
      const rows = await w.t.db
        .select()
        .from(schema.commentFollower)
        .where(eq(schema.commentFollower.commentId, id));
      expect(rows.map((r) => r.personId)).toContain(w.users.rep.userId);
      await setVisibility(w, w.P1, "all");
    });

    it("validation: list required, unknown keys refused, bad cursor 400", async () => {
      expect((await w.call(w.users.rep, "GET", "/inbox")).status).toBe(400);
      expect((await w.call(w.users.rep, "GET", "/inbox?list=all")).status).toBe(400);
      expect((await w.call(w.users.rep, "GET", "/inbox?list=mine&x=1")).status).toBe(400);
      expect((await w.call(w.users.rep, "GET", "/inbox?list=mine&cursor=abc")).status).toBe(400);
      expect((await w.call(null, "GET", "/inbox?list=mine")).status).toBe(401);
      expect((await w.call(null, "GET", "/inbox/counts")).status).toBe(401);
    });
  });

  describe("counts stop at 100", () => {
    it("101 unread threads count as 100", async () => {
      const P = await insertProject(w.t.db, w.O1, "Many");
      await w.t.db
        .update(schema.project)
        .set({ allowedDomains: ["many.test"] })
        .where(eq(schema.project.id, P));
      const values = Array.from({ length: 101 }, () => ({
        id: newId(),
        projectId: P,
        authorType: "user",
        authorId: w.users.owner.userId,
        authorName: "Owner",
        body: "x",
        url: "https://many.test/",
        urlPath: "/",
      }));
      await w.t.db.insert(schema.comment).values(values);
      await w.t.db.insert(schema.commentFollower).values(
        values.map((v) => ({
          commentId: v.id,
          personType: "user",
          personId: w.users.orgAdmin.userId,
          reason: "manual",
        })),
      );
      const c = await counts(w.users.orgAdmin, `?projectId=${P}`);
      expect(c).toEqual({ mine: 0, following: 100, mentions: 0, total: 100 });
    });
  });

  describe("test 7: inbox cursor", () => {
    it("30 threads with one identical last_activity_at, walked with limit 1 and 7, each exactly once", async () => {
      const P = await insertProject(w.t.db, w.O1, "Cursor");
      const values = Array.from({ length: 30 }, () => ({
        id: newId(),
        projectId: P,
        authorType: "user",
        authorId: w.users.orgAdmin.userId,
        authorName: "Org Admin",
        body: "same time",
        url: "https://cursor.test/",
        urlPath: "/",
        lastActivityAt: sql`'2026-11-16T10:00:00.123456Z'::timestamptz`,
      }));
      await w.t.db.insert(schema.comment).values(values);
      for (const limit of [1, 7]) {
        const seen: string[] = [];
        let cursor: string | null = null;
        for (let page = 0; page < 100; page++) {
          const q: string = `list=mine&projectId=${P}&limit=${limit}${cursor ? `&cursor=${cursor}` : ""}`;
          const body = await inbox(w.users.orgAdmin, q);
          seen.push(...body.items.map((c) => c.id));
          cursor = body.nextCursor;
          if (!cursor) break;
        }
        expect(seen).toHaveLength(30);
        expect(new Set(seen).size).toBe(30);
        expect(seen.sort()).toEqual(values.map((v) => v.id).sort());
      }
      await w.t.db.delete(schema.comment).where(
        inArray(
          schema.comment.id,
          values.map((v) => v.id),
        ),
      );
    });
  });
});

describe.skipIf(!reachable)("brief: nothing outside visibility, per actor and setting", () => {
  let w: World;
  let s: SeededComments;
  let extra: { mentionsMod: string; assignedToRep: string; guestsSecond: string };
  let g2: { id: string; token: string };

  beforeAll(async () => {
    w = await createWorld();
    s = await seedComments(w);
    g2 = await joinGuest(w, w.P1, w.O1, "Second Guest");
    await setVisibility(w, w.P1, "all");
    extra = {
      mentionsMod: await postComment(w, w.users.padmin, w.P1, {
        body: `for ${mentionOf(userRef(w.users.mod))}`,
        url: URL_P1(),
      }),
      assignedToRep: await postComment(w, w.users.padmin, w.P1, { body: "assign", url: URL_P1() }),
      guestsSecond: await postComment(w, g2.token, w.P1, { body: "second guest", url: URL_P1() }),
    };
    await w.call(w.users.padmin, "PATCH", `/comments/${extra.assignedToRep}`, {
      assigneeId: w.users.rep.userId,
    });
    // Everyone follows and is mentioned on every P1 thread directly, as if by an old setting.
    const people = [
      ...[
        w.users.rep,
        w.users.mod,
        w.users.padmin,
        w.users.owner,
        w.users.orgAdmin,
        w.users.rep2,
        w.users.root,
        w.users.stranger,
        w.users.xowner,
      ].map(userRef),
      guestRef(w.guests.p1),
      guestRef(g2),
      guestRef(w.guests.p2),
    ];
    const all = [s.rep, s.mod, s.guest, s.key, s.p2, s.x1, ...Object.values(extra)];
    await w.t.db
      .insert(schema.commentFollower)
      .values(
        all.flatMap((commentId) =>
          people.map((p) => ({ commentId, personType: p.type, personId: p.id, reason: "manual" })),
        ),
      )
      .onConflictDoNothing();
    // A mention of rep on X1 and of guest p1 on P2: outside their projects, grants nothing.
    await insertMention(w, s.x1, userRef(w.users.rep));
    await insertMention(w, s.p2, guestRef(w.guests.p1));
  });
  afterAll(() => w?.t.close());

  /** The exact P1/P2/X1 threads each actor may see, per setting of P1. */
  const expected = (who: string, visibility: "own" | "all"): string[] => {
    const p1All = [s.rep, s.mod, s.guest, s.key, ...Object.values(extra)];
    switch (who) {
      case "owner":
      case "orgAdmin":
        return [...p1All, s.p2];
      case "padmin":
      case "mod":
        return p1All;
      case "rep":
        return visibility === "all" ? p1All : [s.rep, extra.assignedToRep];
      case "guest":
        return visibility === "all" ? p1All : [s.guest];
      case "guest2":
        return visibility === "all" ? p1All : [extra.guestsSecond];
      case "rep2":
        return [s.p2]; // P2 stays "all" by default (invited-only)
      case "guestP2":
        return [s.p2];
      case "root":
      case "stranger":
        return [];
      case "xowner":
        return [s.x1];
      default:
        throw new Error(who);
    }
  };

  const credOf = (who: string): Cred => {
    switch (who) {
      case "guest":
        return w.guests.p1.token;
      case "guest2":
        return g2.token;
      case "guestP2":
        return w.guests.p2.token;
      default:
        return w.users[who as keyof World["users"]];
    }
  };

  const ACTORS = [
    "owner",
    "orgAdmin",
    "padmin",
    "mod",
    "rep",
    "guest",
    "guest2",
    "rep2",
    "guestP2",
    "root",
    "stranger",
    "xowner",
  ];

  for (const visibility of ["own", "all"] as const) {
    describe(`P1 in ${visibility} mode`, () => {
      beforeAll(() => setVisibility(w, w.P1, visibility));

      it.each(ACTORS)("%s: every inbox list and count is within the visible set", async (who) => {
        const cred = credOf(who);
        const allowed = new Set(expected(who, visibility));
        const seen = new Set<string>();
        for (const list of ["mine", "following", "mentions"]) {
          for (const unread of ["", "&unread=true"]) {
            const res = await w.call(cred, "GET", `/inbox?list=${list}${unread}&limit=100`);
            expect(res.status).toBe(200);
            const text = await res.text();
            expect(text).not.toMatch(EMAILS);
            for (const c of (JSON.parse(text) as { items: Comment[] }).items) {
              expect(allowed.has(c.id), `${who} ${list} saw ${c.id}`).toBe(true);
              seen.add(c.id);
              for (const p of c.mentions) {
                // A mentioned person is someone the actor could list, or the actor.
                expect(p.type === "user" || p.type === "guest").toBe(true);
              }
            }
          }
        }
        // Following covers every visible thread here (everyone follows everything).
        const following = (
          await json<{ items: Comment[] }>(
            await w.call(cred, "GET", "/inbox?list=following&limit=100"),
          )
        ).items.map((c) => c.id);
        expect(following.sort()).toEqual([...allowed].sort());
        const c = await json<InboxCounts>(await w.call(cred, "GET", "/inbox/counts"));
        for (const n of [c.mine, c.following, c.mentions, c.total]) {
          expect(n).toBeLessThanOrEqual(allowed.size);
        }
        expect(c.following).toBeLessThanOrEqual(following.length);
      });

      it.each(ACTORS)("%s: thread mentions only name people the actor could list", async (who) => {
        const cred = credOf(who);
        for (const id of expected(who, visibility)) {
          const res = await w.call(cred, "GET", `/comments/${id}`);
          expect(res.status).toBe(200);
          const { comment } = await json<{ comment: Comment }>(res);
          const peopleRes = await w.call(cred, "GET", `/projects/${comment.projectId}/people`);
          const listed = new Set(
            (await json<{ people: Person[] }>(peopleRes)).people.map((p) => `${p.type}:${p.id}`),
          );
          // Review L9: a reader who sees every thread of the project (staff) is shown every
          // person with a mention row on it, also one who has left; anyone else only people
          // they could list, or themself.
          const seesAll =
            ["owner", "orgAdmin", "padmin", "mod", "xowner"].includes(who) ||
            (visibility === "all" && comment.projectId === w.P1) ||
            comment.projectId === w.P2;
          const rows = new Set(
            (
              await w.t.db
                .select({ type: schema.mention.personType, id: schema.mention.personId })
                .from(schema.mention)
                .where(eq(schema.mention.commentId, id))
            ).map((r) => `${r.type}:${r.id}`),
          );
          for (const p of comment.mentions) {
            const self =
              (typeof cred === "string" && p.type === "guest") ||
              (typeof cred !== "string" &&
                cred !== null &&
                "userId" in cred &&
                p.id === cred.userId);
            const key = `${p.type}:${p.id}`;
            expect(rows.has(key), `${who} sees ${p.name} without a mention row`).toBe(true);
            if (!seesAll) expect(listed.has(key) || self, `${who} sees ${p.name}`).toBe(true);
          }
        }
        // Hidden threads are 404 and their follow state cannot be probed. The instance admin
        // reaches every thread directly (noted in the audit log); only their inbox is limited
        // to their own memberships.
        const all = [s.rep, s.mod, s.guest, s.key, s.p2, s.x1, ...Object.values(extra)];
        const visible = new Set(who === "root" ? all : expected(who, visibility));
        for (const id of all.filter((x) => !visible.has(x))) {
          expect((await w.call(cred, "GET", `/comments/${id}`)).status).toBe(404);
          expect((await w.call(cred, "PUT", `/comments/${id}/follow`)).status).toBe(404);
          expect((await w.call(cred, "POST", `/comments/${id}/read`, {})).status).toBe(404);
        }
      });

      it.each(ACTORS)("%s: people lists never carry an email or a public guest", async (who) => {
        const cred = credOf(who);
        for (const projectId of [w.P1, w.P2, w.X1]) {
          const res = await w.call(cred, "GET", `/projects/${projectId}/people`);
          if (res.status !== 200) {
            expect([403, 404]).toContain(res.status);
            continue;
          }
          const text = await res.text();
          expect(text).not.toMatch(EMAILS);
          const people = (JSON.parse(text) as { people: Person[] }).people;
          if (
            projectId === w.P1 &&
            visibility === "own" &&
            ["rep", "guest", "guest2"].includes(who)
          ) {
            expect(people.every((p) => p.staff)).toBe(true);
            expect(people.some((p) => p.type === "guest")).toBe(false);
          }
        }
      });
    });
  }

  it("an API key: inbox 403, people names only", async () => {
    expect((await w.call(w.keys.rw, "GET", "/inbox?list=mine")).status).toBe(403);
    const res = await w.call(w.keys.rw, "GET", `/projects/${w.P1}/people`);
    expect(await res.text()).not.toMatch(EMAILS);
  });
});
