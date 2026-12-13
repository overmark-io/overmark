import { newId, schema } from "@overmark/db";
import type { Comment, Reply } from "@overmark/shared";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { DomainEvent } from "../../events";
import {
  COMMENT_DOMAINS,
  createWorld,
  guestRef,
  mentionOf,
  postComment,
  recordEvents,
  type SeededComments,
  seedComments,
  setVisibility,
  userRef,
  type World,
} from "../../test/world";
import { databaseReachable } from "../../test-db";

// Comments design part B tests 8 and 9: one event of the right type and payload per change,
// emitted inside the transaction; a throwing listener rolls the change back; a listener's write
// through `tx` commits with it; a rolled-back write is never observed. Removal and revocation
// delete follower and read rows; mentions stay; re-adding restores mention access only.

const reachable = await databaseReachable();
const URL_P1 = (path = "/e") => `https://${COMMENT_DOMAINS.P1}${path}`;
const EXACT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;

async function json<T>(res: Response): Promise<T> {
  return (await res.json()) as T;
}

describe.skipIf(!reachable)("events", () => {
  let w: World;
  let s: SeededComments;
  let events: DomainEvent[];
  /** When set, the listener throws for events of this type. */
  let failOn: string | null = null;
  /** When set, the listener writes an audit row through tx for every event. */
  let writeThroughTx = false;

  beforeAll(async () => {
    w = await createWorld();
    s = await seedComments(w);
    await setVisibility(w, w.P1, "all");
    events = recordEvents(w);
    w.t.events.on(async (tx, event) => {
      if (failOn === event.type) throw new Error(`listener refused ${event.type}`);
      if (writeThroughTx) {
        await tx.insert(schema.auditLog).values({
          id: newId(),
          actorType: "system",
          actorId: null,
          actorLabel: "listener",
          via: "system",
          action: `event.${event.type}`,
          targetType: "comment",
          targetId: event.commentId,
          meta: { eventId: event.id },
        });
      }
    });
  });
  afterAll(() => w?.t.close());
  beforeEach(() => {
    events.length = 0;
    failOn = null;
    writeThroughTx = false;
  });

  const base = (commentId: string, actor: DomainEvent["actor"]) => ({
    id: expect.any(String),
    at: expect.stringMatching(EXACT),
    organizationId: w.O1,
    projectId: w.P1,
    commentId,
    actor,
  });
  type Actor = DomainEvent["actor"];
  const repActor = (): Actor => ({ type: "user", id: w.users.rep.userId, name: "Reporter" });
  const modActor = (): Actor => ({ type: "user", id: w.users.mod.userId, name: "Moderator" });

  it("test 8: each change emits exactly one event with the designed payload, in order", async () => {
    const res = await w.call(w.users.rep, "POST", `/projects/${w.P1}/comments`, {
      body: `new ${mentionOf(userRef(w.users.mod))}`,
      url: URL_P1(),
    });
    const { comment } = await json<{ comment: Comment }>(res);
    const id = comment.id;
    expect(events).toEqual([
      { ...base(id, repActor()), type: "comment.created" },
      {
        ...base(id, repActor()),
        type: "comment.mentioned",
        replyId: null,
        mentioned: [userRef(w.users.mod)],
      },
    ]);
    // The created event's `at` is the comment's activity time.
    expect(events[0]?.at).toBe(comment.lastActivityAt);
    expect(events[0]?.id).not.toBe(events[1]?.id);

    events.length = 0;
    await w.call(w.users.rep, "PATCH", `/comments/${id}`, { body: "edited" });
    expect(events).toEqual([
      { ...base(id, repActor()), type: "comment.updated", fields: ["body"] },
    ]);

    events.length = 0;
    await w.call(w.users.mod, "PATCH", `/comments/${id}`, { status: "resolved" });
    expect(events).toEqual([
      { ...base(id, modActor()), type: "comment.status_changed", from: "open", to: "resolved" },
    ]);

    events.length = 0;
    await w.call(w.users.mod, "PATCH", `/comments/${id}`, { status: "resolved" });
    expect(events).toEqual([]); // same status: nothing

    events.length = 0;
    await w.call(w.users.mod, "PATCH", `/comments/${id}`, { assigneeId: w.users.padmin.userId });
    expect(events).toEqual([
      {
        ...base(id, modActor()),
        type: "comment.assigned",
        from: null,
        to: w.users.padmin.userId,
        cause: "assign",
      },
    ]);

    events.length = 0;
    const r = await json<{ reply: Reply; comment: Comment }>(
      await w.call(w.guests.p1.token, "POST", `/comments/${id}/replies`, {
        body: `re ${mentionOf(userRef(w.users.rep))}`,
      }),
    );
    const gActor: Actor = { type: "guest", id: w.guests.p1.id, name: "Gina" };
    expect(events).toEqual([
      { ...base(id, gActor), type: "reply.created", replyId: r.reply.id },
      {
        ...base(id, gActor),
        type: "comment.mentioned",
        replyId: r.reply.id,
        mentioned: [userRef(w.users.rep)],
      },
    ]);
    expect(events[0]?.at).toBe(r.comment.lastActivityAt);

    events.length = 0;
    await w.call(w.guests.p1.token, "PATCH", `/comments/${id}/replies/${r.reply.id}`, {
      body: "re edited",
    });
    expect(events).toEqual([{ ...base(id, gActor), type: "reply.updated", replyId: r.reply.id }]);

    events.length = 0;
    await w.call(w.users.mod, "DELETE", `/comments/${id}/replies/${r.reply.id}`);
    expect(events).toEqual([
      { ...base(id, modActor()), type: "reply.deleted", replyId: r.reply.id },
    ]);

    events.length = 0;
    await w.call(w.keys.rw, "DELETE", `/comments/${id}`);
    expect(events).toEqual([
      { ...base(id, { type: "api_key", id: w.keyIds.rw, name: "rw" }), type: "comment.deleted" },
    ]);
  });

  it("follow, unfollow, read and GET emit nothing", async () => {
    const id = await postComment(w, w.users.mod, w.P1, { body: "quiet", url: URL_P1() });
    events.length = 0;
    await w.call(w.users.rep, "PUT", `/comments/${id}/follow`);
    await w.call(w.users.rep, "DELETE", `/comments/${id}/follow`);
    await w.call(w.users.rep, "POST", `/comments/${id}/read`, {});
    await w.call(w.users.rep, "GET", `/comments/${id}`);
    await w.call(w.users.rep, "GET", "/inbox?list=following");
    expect(events).toEqual([]);
  });

  it("removal: one comment.assigned with cause access_removed per thread", async () => {
    const u = await w.t.user(`assignee-${newId()}@x.test`, "Assignee");
    await w.t.db
      .insert(schema.projectMember)
      .values({ projectId: w.P1, userId: u.userId, role: "reporter" });
    const a = await postComment(w, w.users.mod, w.P1, { body: "a", url: URL_P1() });
    const b = await postComment(w, w.users.mod, w.P1, { body: "b", url: URL_P1() });
    for (const id of [a, b]) {
      await w.call(w.users.mod, "PATCH", `/comments/${id}`, { assigneeId: u.userId });
    }
    events.length = 0;
    const res = await w.call(w.users.padmin, "DELETE", `/projects/${w.P1}/members/${u.userId}`);
    expect(res.status).toBe(200);
    const padmin: Actor = { type: "user", id: w.users.padmin.userId, name: "Project Admin" };
    const byId = (x: string, y: string) => (x < y ? -1 : x > y ? 1 : 0);
    expect(events.sort((x, y) => byId(x.commentId, y.commentId))).toEqual(
      [a, b].sort(byId).map((id) => ({
        ...base(id, padmin),
        type: "comment.assigned",
        from: u.userId,
        to: null,
        cause: "access_removed",
      })),
    );
  });

  it("a listener that throws rolls the change back: no row, no event delivered", async () => {
    failOn = "comment.created";
    const before = await w.t.db.select({ id: schema.comment.id }).from(schema.comment);
    const res = await w.call(w.users.rep, "POST", `/projects/${w.P1}/comments`, {
      body: "never",
      url: URL_P1("/never"),
    });
    expect(res.status).toBe(500);
    const after = await w.t.db.select({ id: schema.comment.id }).from(schema.comment);
    expect(after.length).toBe(before.length);
    // The recording listener ran first (registration order) but the change is gone.
    const rows = await w.t.db
      .select()
      .from(schema.commentFollower)
      .where(eq(schema.commentFollower.personId, w.users.rep.userId));
    expect(rows.every((r) => after.some((c) => c.id === r.commentId))).toBe(true);

    failOn = "reply.created";
    const id = s.rep;
    const [c0] = await w.t.db.select().from(schema.comment).where(eq(schema.comment.id, id));
    expect(
      (await w.call(w.users.mod, "POST", `/comments/${id}/replies`, { body: "no" })).status,
    ).toBe(500);
    const [c1] = await w.t.db.select().from(schema.comment).where(eq(schema.comment.id, id));
    expect(c1?.replyCount).toBe(c0?.replyCount);
    expect(c1?.lastActivityAt.getTime()).toBe(c0?.lastActivityAt.getTime());
  });

  it("a listener that writes through tx commits with the change", async () => {
    writeThroughTx = true;
    const id = await postComment(w, w.users.rep, w.P1, { body: "durable", url: URL_P1() });
    const rows = await w.t.db
      .select()
      .from(schema.auditLog)
      .where(eq(schema.auditLog.targetId, id));
    expect(rows.map((r) => r.action)).toEqual(["event.comment.created"]);
    expect(rows[0]?.meta).toEqual({ eventId: events[0]?.id });
  });

  it("a write rolled back after emitting leaves no durable trace of the event", async () => {
    // The listener writes through tx, then the change fails later in the same transaction
    // (a mention of nobody is validated before emitting; use the reply limit instead: a
    // throwing second listener on the mention event).
    writeThroughTx = true;
    failOn = "comment.mentioned";
    const res = await w.call(w.users.mod, "POST", `/projects/${w.P1}/comments`, {
      body: `rolled ${mentionOf(userRef(w.users.rep))}`,
      url: URL_P1("/rolled"),
    });
    expect(res.status).toBe(500);
    const created = events.filter((e) => e.type === "comment.created");
    expect(created).toHaveLength(1); // emitted in the transaction...
    const commentId = created[0]?.commentId as string;
    const [row] = await w.t.db
      .select()
      .from(schema.comment)
      .where(eq(schema.comment.id, commentId));
    expect(row).toBeUndefined(); // ...but nothing of it committed
    const audit = await w.t.db
      .select()
      .from(schema.auditLog)
      .where(eq(schema.auditLog.targetId, commentId));
    expect(audit).toEqual([]);
  });

  it("a validation failure emits nothing", async () => {
    const res = await w.call(w.users.mod, "POST", `/projects/${w.P1}/comments`, {
      body: `x ${mentionOf({ type: "user", id: newId() })}`,
      url: URL_P1(),
    });
    expect(res.status).toBe(400);
    expect(
      (await w.call(w.users.rep, "PATCH", `/comments/${s.mod}`, { status: "resolved" })).status,
    ).toBe(403);
    expect(events).toEqual([]);
  });
});

describe.skipIf(!reachable)("test 9: removal and revocation clear follows and read state", () => {
  let w: World;

  beforeAll(async () => {
    w = await createWorld();
    await seedComments(w);
    await setVisibility(w, w.P1, "own");
  });
  afterAll(() => w?.t.close());

  const rowsOf = async (person: { type: string; id: string }) => ({
    follows: await w.t.db
      .select()
      .from(schema.commentFollower)
      .where(eq(schema.commentFollower.personId, person.id)),
    reads: await w.t.db
      .select()
      .from(schema.commentRead)
      .where(eq(schema.commentRead.personId, person.id)),
    mentions: await w.t.db
      .select()
      .from(schema.mention)
      .where(eq(schema.mention.personId, person.id)),
  });

  it("project removal: follows and reads go, mentions stay; re-adding restores mention access only", async () => {
    const u = await w.t.user(`re-${newId()}@x.test`, "Readded");
    await w.t.db
      .insert(schema.projectMember)
      .values({ projectId: w.P1, userId: u.userId, role: "reporter" });
    const own = await postComment(w, u, w.P1, { body: "mine", url: URL_P1() });
    const mentioned = await postComment(w, w.users.mod, w.P1, {
      body: `see ${mentionOf(userRef(u))}`,
      url: URL_P1(),
    });
    await w.call(u, "POST", `/comments/${mentioned}/read`, {});
    let r = await rowsOf(userRef(u));
    expect(r.follows.length).toBe(2);
    expect(r.reads.length).toBe(2);
    expect(r.mentions.length).toBe(1);

    await w.call(w.users.padmin, "DELETE", `/projects/${w.P1}/members/${u.userId}`);
    r = await rowsOf(userRef(u));
    expect(r.follows).toEqual([]);
    expect(r.reads).toEqual([]);
    expect(r.mentions.length).toBe(1);
    expect((await w.call(u, "GET", `/comments/${mentioned}`)).status).toBe(404);

    await w.t.db
      .insert(schema.projectMember)
      .values({ projectId: w.P1, userId: u.userId, role: "reporter" });
    // The mention counts again (own mode), the own thread is theirs, follows do not return.
    expect((await w.call(u, "GET", `/comments/${mentioned}`)).status).toBe(200);
    expect((await w.call(u, "GET", `/comments/${own}`)).status).toBe(200);
    const view = await json<{ comment: Comment }>(await w.call(u, "GET", `/comments/${mentioned}`));
    expect(view.comment.following).toBe(false);
    expect(view.comment.unread).toBe(true);
    expect((await rowsOf(userRef(u))).follows).toEqual([]);
  });

  it("leaving on one's own while assigned leaves no follow or read row behind", async () => {
    const u = await w.t.user(`leave-${newId()}@x.test`, "Leaver");
    await w.t.db
      .insert(schema.projectMember)
      .values({ projectId: w.P1, userId: u.userId, role: "reporter" });
    const id = await postComment(w, w.users.mod, w.P1, { body: "yours", url: URL_P1() });
    await w.call(w.users.mod, "PATCH", `/comments/${id}`, { assigneeId: u.userId });
    await w.call(u, "POST", `/comments/${id}/read`, {});
    expect((await rowsOf(userRef(u))).follows.length).toBe(1);
    const res = await w.call(u, "DELETE", `/projects/${w.P1}/members/${u.userId}`);
    expect(res.status).toBe(200);
    expect(
      ((await res.json()) as { removed: { threadsUnassigned: number } }).removed.threadsUnassigned,
    ).toBe(1);
    const r = await rowsOf(userRef(u));
    expect(r.follows).toEqual([]);
    expect(r.reads).toEqual([]);
  });

  it("organization removal clears rows in every project of the organization only", async () => {
    const u = await w.t.user(`org-${newId()}@x.test`, "Org Person");
    await w.t.db.insert(schema.member).values({
      id: newId(),
      organizationId: w.O1,
      userId: u.userId,
      role: "admin",
      createdAt: new Date(),
    });
    const a = await postComment(w, u, w.P1, { body: "p1", url: URL_P1() });
    const b = await postComment(w, u, w.P2, { body: "p2", url: `https://${COMMENT_DOMAINS.P2}/` });
    // A row on another organization's thread (as if from an earlier membership) stays.
    const [x1] = await w.t.db
      .select({ id: schema.comment.id })
      .from(schema.comment)
      .where(eq(schema.comment.projectId, w.X1));
    await w.t.db.insert(schema.commentFollower).values({
      commentId: x1?.id as string,
      personType: "user",
      personId: u.userId,
      reason: "manual",
    });
    expect((await rowsOf(userRef(u))).follows.length).toBe(3);
    const res = await w.call(w.users.owner, "DELETE", `/organizations/${w.O1}/members/${u.userId}`);
    expect(res.status).toBe(200);
    const r = await rowsOf(userRef(u));
    expect(r.follows.map((f) => f.commentId)).toEqual([x1 ? x1.id : "missing"]);
    expect(r.reads.map((f) => f.commentId).filter((id) => id === a || id === b)).toEqual([]);
  });

  it("guest revocation clears follows and reads; mentions stay", async () => {
    const { joinGuest } = await import("../../test/world");
    const g = await joinGuest(w, w.P1, w.O1, "Revoked Rita");
    await setVisibility(w, w.P1, "all");
    const own = await postComment(w, g.token, w.P1, { body: "rita", url: URL_P1() });
    const m = await postComment(w, w.users.mod, w.P1, {
      body: `${mentionOf(guestRef(g))}`,
      url: URL_P1(),
    });
    await w.call(g.token, "POST", `/comments/${m}/read`, {});
    expect((await rowsOf(guestRef(g))).follows.length).toBe(2);
    expect(
      (await w.call(w.users.padmin, "DELETE", `/projects/${w.P1}/guests/${g.id}`)).status,
    ).toBe(204);
    const r = await rowsOf(guestRef(g));
    expect(r.follows).toEqual([]);
    expect(r.reads).toEqual([]);
    expect(r.mentions.length).toBe(1);
    expect((await w.call(g.token, "GET", `/comments/${own}`)).status).toBe(401);
    await setVisibility(w, w.P1, "own");
  });
});
