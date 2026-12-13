import { schema } from "@overmark/db";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import * as organizations from "../services/organizations";
import { createNotifyWorld, type NotifyWorld, recordingTransport } from "../test/notify";
import {
  createWorld,
  guestRef,
  mentionOf,
  postComment,
  seedComments,
  setVisibility,
  userRef,
} from "../test/world";
import { databaseReachable } from "../test-db";
import { FAN_OUT_CAP } from "./listener";

const reachable = await databaseReachable();

// Notifications design §10.2 N1: each reason, one email to the right person, none to the actor.

describe.skipIf(!reachable)("notification emails: reasons (N1)", () => {
  let w: NotifyWorld;
  let threads: Awaited<ReturnType<typeof seedComments>>;

  beforeAll(async () => {
    w = await createNotifyWorld();
    threads = await seedComments(w);
    await w.flush();
  });
  afterAll(() => w?.t.close());
  beforeEach(async () => {
    await w.flush();
    w.sent.length = 0;
  });

  it("new comment: staff of the project get one email each, not the author", async () => {
    await postComment(w, w.users.rep, w.P1, {
      body: "Button is broken",
      url: "https://shop.test/x",
    });
    const mails = await w.flush();
    const to = mails.map((m) => m.to).sort();
    expect(to).toEqual(["mod@x.test", "orgadmin@x.test", "owner@x.test", "padmin@x.test"].sort());
    const mail = w.to("owner@x.test")[0];
    expect(mail?.subject).toBe('New comment on Shop: "Button is broken"');
    expect(mail?.text).toContain("Button is broken");
    expect(mail?.headers["List-Unsubscribe-Post"]).toBe("List-Unsubscribe=One-Click");
    expect(mail?.headers["List-Unsubscribe"]).toMatch(
      /^<http:\/\/localhost:3100\/unsubscribe\?token=ou1\./,
    );
    expect(mail?.headers["Auto-Submitted"]).toBe("auto-generated");
    expect(await w.items()).toHaveLength(0);
    expect((await w.rows()).every((r) => r.status === "sent")).toBe(true);
  });

  it("reply: followers, not the replier", async () => {
    const res = await w.call(w.users.mod, "POST", `/comments/${threads.rep}/replies`, {
      body: "Looking into it",
    });
    expect(res.status).toBe(201);
    const mails = await w.flush();
    expect(mails.map((m) => m.to)).toEqual(["rep@x.test"]);
    expect(mails[0]?.subject).toBe("Moderator replied on shop.test/a");
    expect(mails[0]?.text).toContain("Looking into it");
    // One thread: grouped by its comment (A11), and the list header (review R13).
    expect(mails[0]?.headers.References).toBe(`<c-${threads.rep}@localhost>`);
    expect(mails[0]?.headers["In-Reply-To"]).toBeUndefined();
    expect(mails[0]?.headers["List-Id"]).toBe(`"Shop" <${w.P1}.notifications.localhost>`);
  });

  it("mention, assigned, resolved", async () => {
    const res = await w.call(w.users.mod, "POST", `/comments/${threads.mod}/replies`, {
      body: `Thoughts ${mentionOf(userRef(w.users.padmin))}?`,
    });
    expect(res.status).toBe(201);
    let mails = await w.flush();
    expect(mails.map((m) => m.to).sort()).toEqual(["padmin@x.test"]);
    expect(mails[0]?.subject).toBe("Moderator mentioned you on Shop");

    const assign = await w.call(w.users.owner, "PATCH", `/comments/${threads.rep}`, {
      assigneeId: w.users.padmin.userId,
    });
    expect(assign.status).toBe(200);
    mails = await w.flush();
    expect(mails.map((m) => m.to)).toEqual(["padmin@x.test"]);
    expect(mails[0]?.subject).toBe("Owner assigned you a comment on Shop");

    const resolve = await w.call(w.users.padmin, "PATCH", `/comments/${threads.rep}`, {
      status: "resolved",
    });
    expect(resolve.status).toBe(200);
    mails = await w.flush();
    expect(mails.map((m) => m.to)).toEqual(["rep@x.test"]);
    expect(mails[0]?.subject).toBe("Project Admin resolved your comment on Shop");
  });

  it("API-key actions notify; keys never receive", async () => {
    await postComment(w, w.keys.rw, w.P1, { body: "From a key", url: "https://shop.test/k" });
    const mails = await w.flush();
    expect(mails.map((m) => m.to).sort()).toEqual(
      ["mod@x.test", "orgadmin@x.test", "owner@x.test", "padmin@x.test"].sort(),
    );
    expect(mails[0]?.text).toContain("rw commented");
  });

  it("unverified users get nothing", async () => {
    await w.t.db
      .update(schema.user)
      .set({ emailVerified: false })
      .where(eq(schema.user.id, w.users.mod.userId));
    await postComment(w, w.users.rep, w.P1, { body: "Again", url: "https://shop.test/y" });
    const mails = await w.flush();
    expect(mails.map((m) => m.to)).not.toContain("mod@x.test");
    await w.t.db
      .update(schema.user)
      .set({ emailVerified: true })
      .where(eq(schema.user.id, w.users.mod.userId));
  });
});

async function reply(
  w: NotifyWorld,
  cred: Parameters<NotifyWorld["call"]>[0],
  id: string,
  body: string,
) {
  const res = await w.call(cred, "POST", `/comments/${id}/replies`, { body });
  if (res.status !== 201) throw new Error(`reply failed: ${res.status} ${await res.text()}`);
  return ((await res.json()) as { reply: { id: string } }).reply.id;
}

/** Gives guest p1 a confirmed address directly (the pages are tested in guest-email.test.ts). */
async function confirmGuest(w: NotifyWorld, guestId: string, email: string) {
  await w.t.db
    .update(schema.projectGuest)
    .set({ email, emailVerifiedAt: new Date(), emailNotify: true })
    .where(eq(schema.projectGuest.id, guestId));
}

describe.skipIf(!reachable)("notification emails: batching (N2)", () => {
  let w: NotifyWorld;
  let threads: Awaited<ReturnType<typeof seedComments>>;

  beforeAll(async () => {
    w = await createNotifyWorld({ NOTIFY_DIGEST_SECONDS: "300" });
    threads = await seedComments(w);
    await w.flush();
    w.sent.length = 0;
  });
  afterAll(() => w?.t.close());

  it("5 replies by two people and 2 new comments within the window → one digest per recipient", async () => {
    for (let i = 0; i < 5; i++) {
      await reply(w, i % 2 ? w.users.mod : w.users.padmin, threads.rep, `Reply ${i}`);
    }
    await postComment(w, w.users.rep, w.P1, { body: "New one", url: "https://shop.test/n1" });
    await postComment(w, w.users.rep, w.P1, { body: "New two", url: "https://shop.test/n2" });
    // Nothing is due yet: the window is 300 s.
    const mailer = w.t.mailer as import("../mail/mailer").OutboxMailer;
    expect(await mailer.outbox.tick()).toBe(0);
    const pending = (await w.rows()).filter((r) => r.status === "pending");
    for (const row of pending) {
      const wait = row.sendAfter.getTime() - row.createdAt.getTime();
      expect(wait).toBeGreaterThan(299_000);
    }
    // One row per person and project.
    expect(new Set(pending.map((r) => r.dedupeKey)).size).toBe(pending.length);
    const mails = await w.flush();
    const per = new Map<string, number>();
    for (const m of mails) per.set(m.to, (per.get(m.to) ?? 0) + 1);
    for (const n of per.values()) expect(n).toBe(1);
    // The reporter follows the thread (author): 5 replies, one email.
    const rep = w.to("rep@x.test");
    expect(rep).toHaveLength(1);
    expect(rep[0]?.subject).toBe("5 updates on Shop");
    expect(rep[0]?.headers.References).toMatch(/^<c-/);
    // The moderator follows (replied) and is staff: 2 replies by padmin after joining, 2 new.
    const mod = w.to("mod@x.test");
    expect(mod).toHaveLength(1);
    expect(mod[0]?.subject).toMatch(/^\d+ updates on Shop$/);
    expect(mod[0]?.text).toContain("New one");
    expect(mod[0]?.text).toContain("New two");
    expect(mod[0]?.headers.References).toBeUndefined();
  });

  it("an item never moves send_after", async () => {
    await reply(w, w.users.mod, threads.rep, "first");
    const [before] = (await w.rows()).filter(
      (r) => r.status === "pending" && r.toEmail === "rep@x.test",
    );
    await new Promise((r) => setTimeout(r, 20));
    await reply(w, w.users.mod, threads.rep, "second");
    const [after] = (await w.rows()).filter(
      (r) => r.status === "pending" && r.toEmail === "rep@x.test",
    );
    expect(after?.id).toBe(before?.id);
    expect(after?.sendAfter.getTime()).toBe(before?.sendAfter.getTime());
    await w.flush();
  });
});

describe.skipIf(!reachable)("notification emails: send-time checks (N3, N6, N8)", () => {
  let w: NotifyWorld;
  let threads: Awaited<ReturnType<typeof seedComments>>;

  beforeAll(async () => {
    w = await createNotifyWorld({ NOTIFY_DIGEST_SECONDS: "300" });
    threads = await seedComments(w);
    await confirmGuest(w, w.guests.p1.id, "gina@x.test");
  });
  afterAll(() => w?.t.close());
  beforeEach(async () => {
    await w.flush();
    w.sent.length = 0;
    await w.t.db.delete(schema.notificationPreference);
    await setVisibility(w, w.P1, null);
    w.state.fail = false;
  });

  const lastRow = async (to: string) => {
    const rows = (await w.rows()).filter((r) => r.toEmail === to);
    return rows.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0];
  };

  it("a mention removed by an edit before sending → skipped, items gone", async () => {
    const id = await reply(w, w.users.mod, threads.mod, `Hey ${mentionOf(userRef(w.users.rep))}`);
    const edit = await w.call(w.users.mod, "PATCH", `/comments/${threads.mod}/replies/${id}`, {
      body: "Hey all",
    });
    expect(edit.status).toBe(200);
    const mails = await w.flush();
    expect(mails.map((m) => m.to)).not.toContain("rep@x.test");
    expect((await lastRow("rep@x.test"))?.status).toBe("skipped");
    expect(await w.items()).toHaveLength(0);
  });

  it("project switched to own before sending: a follower's reply on someone else's thread is dropped", async () => {
    // rep follows the moderator's thread by replying, then gets a reply by mod.
    await reply(w, w.users.rep, threads.mod, "me too");
    await w.flush();
    w.sent.length = 0;
    await reply(w, w.users.mod, threads.mod, "noted");
    await setVisibility(w, w.P1, "own");
    await w.flush();
    expect(w.to("rep@x.test")).toHaveLength(0);
    expect((await lastRow("rep@x.test"))?.status).toBe("skipped");
  });

  it("guest revoked before sending → skipped", async () => {
    await reply(w, w.users.mod, threads.guest, "Thanks, guest");
    const res = await w.call(w.users.owner, "DELETE", `/projects/${w.P1}/guests/${w.guests.p1.id}`);
    expect(res.status).toBe(204);
    await w.flush();
    expect(w.to("gina@x.test")).toHaveLength(0);
    expect((await lastRow("gina@x.test"))?.status).toBe("skipped");
    // Back for the next tests: unrevoked, following their own thread again.
    await w.t.db
      .update(schema.projectGuest)
      .set({ revokedAt: null })
      .where(eq(schema.projectGuest.id, w.guests.p1.id));
    await w.t.db
      .insert(schema.commentFollower)
      .values({
        commentId: threads.guest,
        personType: "guest",
        personId: w.guests.p1.id,
        reason: "author",
      })
      .onConflictDoNothing();
  });

  it("guests get mentions (review R13)", async () => {
    await reply(w, w.users.mod, threads.mod, `Can you check ${mentionOf(guestRef(w.guests.p1))}?`);
    const mails = await w.flush();
    const mail = mails.find((m) => m.to === "gina@x.test");
    expect(mail?.subject).toBe("Moderator mentioned you on Shop");
    expect(mail?.text).toContain("Can you check");
    expect(mail?.html).not.toContain("Manage notifications");
  });

  it("guests get replies on their own comments", async () => {
    await reply(w, w.users.mod, threads.guest, "We fixed it");
    const mails = await w.flush();
    const mail = mails.find((m) => m.to === "gina@x.test");
    // Host + path only (review R4); the query stays in the "View on site" link.
    expect(mail?.subject).toBe("Moderator replied on shop.test/a");
    expect(mail?.html).toContain("View on site");
    expect(mail?.html).toContain("id=5#overmark-thread=");
    expect(mail?.html).not.toContain("Manage notifications");
    expect(mail?.html).not.toContain("/c/");
  });

  it("user removed from the organization before sending → skipped", async () => {
    await postComment(w, w.users.rep, w.P1, { body: "For the admins", url: "https://shop.test/o" });
    const res = await w.call(
      w.users.owner,
      "DELETE",
      `/organizations/${w.O1}/members/${w.users.orgAdmin.userId}`,
    );
    expect(res.status).toBe(200);
    await w.flush();
    expect(w.to("orgadmin@x.test")).toHaveLength(0);
    expect((await lastRow("orgadmin@x.test"))?.status).toBe("skipped");
    await organizations.addMember(w.t.db, w.O1, w.users.orgAdmin.userId);
  });

  it("comment deleted before sending → items cascade, row skipped", async () => {
    const id = await postComment(w, w.users.rep, w.P1, {
      body: "Oops",
      url: "https://shop.test/d",
    });
    expect((await w.items()).length).toBeGreaterThan(0);
    const res = await w.call(w.users.rep, "DELETE", `/comments/${id}`);
    expect(res.status).toBe(204);
    expect(await w.items()).toHaveLength(0);
    await w.flush();
    expect(w.to("owner@x.test")).toHaveLength(0);
    expect((await lastRow("owner@x.test"))?.status).toBe("skipped");
  });

  it("reopened before sending → the resolved line is dropped; reassigned → assigned dropped", async () => {
    const id = await postComment(w, w.users.rep, w.P1, {
      body: "Fix me",
      url: "https://shop.test/r",
    });
    await w.flush();
    w.sent.length = 0;
    await w.call(w.users.mod, "PATCH", `/comments/${id}`, { status: "resolved" });
    await w.call(w.users.mod, "PATCH", `/comments/${id}`, { status: "open" });
    await w.call(w.users.owner, "PATCH", `/comments/${id}`, { assigneeId: w.users.padmin.userId });
    await w.call(w.users.owner, "PATCH", `/comments/${id}`, { assigneeId: w.users.mod.userId });
    await w.flush();
    expect(w.to("rep@x.test")).toHaveLength(0);
    expect(w.to("padmin@x.test")).toHaveLength(0);
    // The current assignee's line is still true.
    expect(w.to("mod@x.test").map((m) => m.subject)).toEqual([
      "Owner assigned you a comment on Shop",
    ]);
    expect(w.to("owner@x.test")).toHaveLength(0);
  });

  it("preferences: master off, event off, new_comment off with a project on, null inherits", async () => {
    const put = (u: typeof w.users.mod, body: unknown) =>
      w.call(u, "PUT", "/me/notifications", body);
    expect((await put(w.users.mod, { all: false })).status).toBe(200);
    expect((await put(w.users.padmin, { events: { new_comment: false } })).status).toBe(200);
    expect(
      (
        await put(w.users.owner, {
          events: { new_comment: false },
          projects: [{ projectId: w.P1, newComments: true }],
        })
      ).status,
    ).toBe(200);
    await postComment(w, w.users.rep, w.P1, { body: "Prefs", url: "https://shop.test/p" });
    let mails = await w.flush();
    expect(mails.map((m) => m.to).sort()).toEqual(["orgadmin@x.test", "owner@x.test"].sort());
    // The project row deleted by null: the owner inherits "off".
    expect(
      (await put(w.users.owner, { projects: [{ projectId: w.P1, newComments: null }] })).status,
    ).toBe(200);
    await postComment(w, w.users.rep, w.P1, { body: "Prefs 2", url: "https://shop.test/p2" });
    mails = await w.flush();
    expect(mails.map((m) => m.to)).toEqual(["orgadmin@x.test"]);
  });

  it("switching off after queueing → skipped at send", async () => {
    await postComment(w, w.users.rep, w.P1, { body: "Late", url: "https://shop.test/l" });
    await w.call(w.users.owner, "PUT", "/me/notifications", { all: false });
    await w.flush();
    expect(w.to("owner@x.test")).toHaveLength(0);
    expect((await lastRow("owner@x.test"))?.status).toBe("skipped");
  });

  it("retries call prepare again; a revoke between attempts → skipped (N8)", async () => {
    await reply(w, w.users.mod, threads.guest, "Retry me");
    w.state.fail = true;
    await w.flush();
    const row = await lastRow("gina@x.test");
    expect(row?.status).toBe("pending");
    expect(row?.attempts).toBe(1);
    expect(row?.lastError).toMatch(/ETIMEDOUT/);
    expect(await w.items()).not.toHaveLength(0);
    w.state.fail = false;
    await w.t.db
      .update(schema.projectGuest)
      .set({ revokedAt: new Date() })
      .where(eq(schema.projectGuest.id, w.guests.p1.id));
    await w.flush();
    expect(w.to("gina@x.test")).toHaveLength(0);
    expect((await lastRow("gina@x.test"))?.status).toBe("skipped");
    await w.t.db
      .update(schema.projectGuest)
      .set({ revokedAt: null })
      .where(eq(schema.projectGuest.id, w.guests.p1.id));
  });
});

describe.skipIf(!reachable)("notification emails: email off (N7)", () => {
  it("queues nothing with the mailer disabled, and turning it on later sends nothing old", async () => {
    const w = await createWorld();
    try {
      const threads = await seedComments(w);
      await w.call(w.users.mod, "POST", `/comments/${threads.rep}/replies`, { body: "x" });
      await w.call(w.users.mod, "PATCH", `/comments/${threads.rep}`, { status: "resolved" });
      expect(await w.t.db.select().from(schema.emailOutbox)).toHaveLength(0);
      expect(await w.t.db.select().from(schema.notificationItem)).toHaveLength(0);
      const { transport, sent } = recordingTransport();
      w.t = w.t.rebuild({ transport, env: { NOTIFY_DIGEST_SECONDS: "0" } });
      const mailer = w.t.mailer as import("../mail/mailer").OutboxMailer;
      await mailer.outbox.tick();
      expect(sent).toHaveLength(0);
    } finally {
      await w.t.close();
    }
  });
});

describe.skipIf(!reachable)("notification emails: fan-out cap (review R13)", () => {
  it(`one event reaches at most ${FAN_OUT_CAP} people`, async () => {
    const w = await createNotifyWorld();
    try {
      await seedComments(w);
      await w.flush();
      const people = Array.from({ length: FAN_OUT_CAP + 5 }, (_, i) => ({
        id: `fan-${i}`,
        name: `Fan ${i}`,
        email: `fan${i}@x.test`,
        emailVerified: true,
      }));
      await w.t.db.insert(schema.user).values(people);
      await w.t.db
        .insert(schema.projectMember)
        .values(people.map((p) => ({ projectId: w.P1, userId: p.id, role: "moderator" })));
      await postComment(w, w.users.rep, w.P1, { body: "To everyone", url: "https://shop.test/f" });
      const items = await w.items();
      expect(items).toHaveLength(FAN_OUT_CAP);
      expect(new Set(items.map((i) => i.outboxId)).size).toBe(FAN_OUT_CAP);
    } finally {
      await w.t.close();
    }
  });
});
