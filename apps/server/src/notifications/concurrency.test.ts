import { newId, schema } from "@overmark/db";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { OutboxMailer } from "../mail/mailer";
import { waitFor } from "../test/helpers";
import { createNotifyWorld, type NotifyWorld } from "../test/notify";
import { seedComments } from "../test/world";
import { databaseReachable } from "../test-db";
import { digestKey, notificationListener } from "./listener";

const reachable = await databaseReachable();

// Notifications design §1.2 and §10.2 N4–N5: joining a digest while the worker runs, and two
// writers on the same recipients.

describe.skipIf(!reachable)("notification digests under concurrency", () => {
  let w: NotifyWorld;
  let threads: Awaited<ReturnType<typeof seedComments>>;
  let outbox: OutboxMailer["outbox"];

  beforeAll(async () => {
    w = await createNotifyWorld({ NOTIFY_DIGEST_SECONDS: "0" });
    threads = await seedComments(w);
    outbox = (w.t.mailer as OutboxMailer).outbox;
    await w.flush();
    w.sent.length = 0;
  });
  afterAll(() => w?.t.close());

  const listener = () =>
    notificationListener({ windowSeconds: 0, logger: { child: () => ({ warn() {} }) } as never });

  /** A reply event on the reporter's thread, as `recordChange` would emit it. */
  const replyEvent = (replyId: string) => ({
    id: newId(),
    at: new Date().toISOString(),
    organizationId: w.O1,
    projectId: w.P1,
    commentId: threads.rep,
    actor: { type: "user" as const, id: w.users.mod.userId, name: "Moderator" },
    type: "reply.created" as const,
    replyId,
  });

  async function insertReply(body: string): Promise<string> {
    const id = newId();
    await w.t.db.insert(schema.commentReply).values({
      id,
      commentId: threads.rep,
      authorType: "user",
      authorId: w.users.mod.userId,
      authorName: "Moderator",
      body,
    });
    return id;
  }

  it("N4: an open change holding the digest row: the worker skips it, then sends it with the item", async () => {
    const first = await insertReply("first");
    // A committed item: the reporter's digest row exists and is due.
    await w.t.db.transaction((tx) => listener()(tx, replyEvent(first)));
    const second = await insertReply("second");
    let release!: () => void;
    const held = new Promise<void>((r) => {
      release = r;
    });
    let joined!: () => void;
    const inside = new Promise<void>((r) => {
      joined = r;
    });
    const change = w.t.db.transaction(async (tx) => {
      await listener()(tx, replyEvent(second));
      joined();
      await held;
    });
    // The listener has run (the row lock is taken) and the change is still open.
    await inside;
    await waitFor(async () => {
      const rows = await w.t.db.$client`
        select 1 from pg_stat_activity
        where state = 'idle in transaction' and datname = current_database()`;
      return rows.length > 0;
    });
    // The row is locked by the open change: the claim skips it.
    expect(await outbox.tick()).toBe(0);
    expect(w.to("rep@x.test")).toHaveLength(0);
    release();
    await change;
    await outbox.tick();
    const mails = w.to("rep@x.test");
    expect(mails).toHaveLength(1);
    expect(mails[0]?.text).toContain("first");
    expect(mails[0]?.text).toContain("second");
    w.sent.length = 0;
  });

  it("N4: claim first, then an event → a second pending row; both delivered, no item lost", async () => {
    const a = await insertReply("before claim");
    await w.t.db.transaction((tx) => listener()(tx, replyEvent(a)));
    const key = digestKey("user", w.users.rep.userId, w.P1);
    // Simulate the worker's claim: the row leaves `pending`.
    await w.t.db.execute(
      sql`update email_outbox set status = 'sending', attempts = attempts + 1, locked_until = now() - interval '1 second' where dedupe_key = ${key} and status = 'pending'`,
    );
    const b = await insertReply("after claim");
    await w.t.db.transaction((tx) => listener()(tx, replyEvent(b)));
    const rows = (await w.rows()).filter((r) => r.dedupeKey === key && r.status !== "sent");
    expect(rows.map((r) => r.status).sort()).toEqual(["pending", "sending"]);
    // The expired lease makes the first row claimable again; both go.
    await outbox.tick();
    const texts = w.to("rep@x.test").map((m) => m.text);
    expect(texts).toHaveLength(2);
    expect(texts.join("\n")).toContain("before claim");
    expect(texts.join("\n")).toContain("after claim");
    expect(await w.items()).toHaveLength(0);
    w.sent.length = 0;
  });

  it("R1: a failed send while a second digest row is pending → items join it, nothing stuck in sending", async () => {
    const a = await insertReply("first attempt");
    await w.t.db.transaction((tx) => listener()(tx, replyEvent(a)));
    const key = digestKey("user", w.users.rep.userId, w.P1);
    const [rowA] = (await w.rows()).filter((r) => r.dedupeKey === key && r.status === "pending");
    // A worker claims A (lease already over, so this tick re-claims it) …
    await w.t.db.execute(
      sql`update email_outbox set status = 'sending', attempts = 1, locked_until = now() - interval '1 second' where id = ${rowA?.id}`,
    );
    // … and meanwhile a new event opens pending row B, not yet due.
    const b = await insertReply("while sending");
    await w.t.db.transaction((tx) => listener()(tx, replyEvent(b)));
    await w.t.db.execute(
      sql`update email_outbox set send_after = now() + interval '1 hour' where dedupe_key = ${key} and status = 'pending'`,
    );
    w.state.fail = true;
    try {
      await outbox.tick();
    } finally {
      w.state.fail = false;
    }
    const rows = (await w.rows()).filter((r) => r.dedupeKey === key && r.status !== "sent");
    const after = rows.find((r) => r.id === rowA?.id);
    expect(after?.status).toBe("skipped");
    expect(after?.lastError).toMatch(/ETIMEDOUT/);
    const pending = rows.filter((r) => r.status === "pending");
    expect(pending).toHaveLength(1);
    // A's item moved to B; B keeps its own window.
    const items = await w.items();
    expect(items.map((i) => i.outboxId)).toEqual([pending[0]?.id, pending[0]?.id]);
    expect(items.map((i) => i.replyId).sort()).toEqual([a, b].sort());
    expect(pending[0]?.sendAfter.getTime()).toBeGreaterThan(Date.now() + 30 * 60 * 1000);
    await w.flush();
    const mails = w.to("rep@x.test");
    expect(mails).toHaveLength(1);
    expect(mails[0]?.text).toContain("first attempt");
    expect(mails[0]?.text).toContain("while sending");
    expect(await w.items()).toHaveLength(0);
    w.sent.length = 0;
  });

  it("R1: a failed send with no other pending row goes back to pending with its backoff", async () => {
    // Rows of earlier tests (one `skipped` with this key) are not this test's row.
    const earlier = new Set((await w.rows()).map((r) => r.id));
    const a = await insertReply("alone");
    await w.t.db.transaction((tx) => listener()(tx, replyEvent(a)));
    const key = digestKey("user", w.users.rep.userId, w.P1);
    w.state.fail = true;
    try {
      await outbox.tick();
    } finally {
      w.state.fail = false;
    }
    const [row] = (await w.rows()).filter(
      (r) => r.dedupeKey === key && r.status !== "sent" && !earlier.has(r.id),
    );
    expect(row?.status).toBe("pending");
    expect(row?.attempts).toBe(1);
    expect(row?.sendAfter.getTime()).toBeGreaterThan(Date.now() + 20 * 1000);
    await w.flush();
    expect(
      w
        .to("rep@x.test")
        .map((m) => m.text)
        .join(),
    ).toContain("alone");
    w.sent.length = 0;
  });

  it("N5: concurrent replies on different threads with the same recipients never deadlock", async () => {
    // Ten verified moderators of P1 follow both threads, so every reply fans out to the same
    // ten digest rows.
    const people = Array.from({ length: 10 }, (_, i) => ({ id: newId(), email: `fan${i}@x.test` }));
    await w.t.db
      .insert(schema.user)
      .values(
        people.map((p, i) => ({ id: p.id, name: `Fan ${i}`, email: p.email, emailVerified: true })),
      );
    await w.t.db
      .insert(schema.projectMember)
      .values(people.map((p) => ({ projectId: w.P1, userId: p.id, role: "moderator" })));
    const ids = people.map((p) => p.id);
    for (const id of ids) {
      for (const thread of [threads.rep, threads.mod]) {
        await w.t.db
          .insert(schema.commentFollower)
          .values({ commentId: thread, personType: "user", personId: id, reason: "manual" });
      }
    }
    const statuses = await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        w
          .call(
            i % 2 ? w.users.mod : w.users.padmin,
            "POST",
            `/comments/${i % 2 ? threads.rep : threads.mod}/replies`,
            {
              body: `parallel ${i}`,
            },
          )
          .then((r) => r.status),
      ),
    );
    for (const s of statuses) expect([201, 503]).toContain(s);
    const ok = statuses.filter((s) => s === 201).length;
    expect(ok).toBeGreaterThan(0);
    const items = await w.items();
    // Every successful reply left one item per follower that is not its author.
    for (const id of ids) {
      expect(items.filter((i) => i.personId === id).length).toBe(ok);
    }
    w.sent.length = 0;
    await w.flush();
    for (const p of people) expect(w.to(p.email)).toHaveLength(1);
  });
});
