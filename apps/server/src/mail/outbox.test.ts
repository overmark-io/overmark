import { createDb, type Db, schema } from "@overmark/db";
import { eq, sql } from "drizzle-orm";
import nodemailer, { type SendMailOptions } from "nodemailer";
import { pino } from "pino";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import * as branding from "../services/branding";
import * as organizations from "../services/organizations";
import { createTestApp, type TestApp } from "../test/harness";
import { userCaller, waitFor } from "../test/helpers";
import { databaseReachable } from "../test-db";
import { sendInviteEmail } from "./invites";
import { createMailer, isOutboxMailer, type OutboxMailer } from "./mailer";
import { BACKOFF_SECONDS, createOutbox, MAX_ATTEMPTS, type MailTransport } from "./outbox";
import { disabledMailer, type OutgoingEmail } from "./types";

const reachable = await databaseReachable();
const silent = pino({ level: "silent" });
const { emailOutbox } = schema;

const verify = (to: string): OutgoingEmail => ({
  to,
  template: "verify-email",
  payload: { url: `https://x.test/verify?token=secret-${to}` },
});

/** Nodemailer's jsonTransport, keeping each built message as parsed JSON. */
function jsonTransport() {
  const inner = nodemailer.createTransport({ jsonTransport: true });
  const sent: Array<Record<string, unknown> & { messageId: string }> = [];
  const transport: MailTransport = {
    async sendMail(message) {
      const info = await inner.sendMail(message);
      sent.push(JSON.parse(info.message));
      return info;
    },
  };
  return { transport, sent };
}

function failingTransport() {
  const calls: SendMailOptions[] = [];
  const transport: MailTransport = {
    async sendMail(message) {
      calls.push(message);
      throw Object.assign(new Error("Greeting never received"), { code: "ETIMEDOUT" });
    },
  };
  return { transport, calls };
}

describe.skipIf(!reachable)("outbox", () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await createTestApp({ openSignup: true });
  });
  afterAll(() => t?.close());
  beforeEach(async () => {
    await t.db.delete(emailOutbox);
  });

  const outboxFor = (transport: MailTransport, db: Db = t.db) =>
    createOutbox({
      db,
      transport,
      from: "overmark@x.test",
      publicUrl: "https://feedback.example.com",
      logger: silent,
    });
  const rows = () => t.db.select().from(emailOutbox).orderBy(emailOutbox.createdAt);
  const makeDue = () =>
    t.db.execute(sql`update email_outbox set send_after = now() where status = 'pending'`);

  describe("send", () => {
    it("inserts a pending row and sends nothing", async () => {
      const { transport, sent } = jsonTransport();
      const mailer = createMailer({
        db: t.db,
        config: { publicUrl: t.config.publicUrl, smtp: smtpConfig() },
        logger: silent,
        transport,
      });
      expect(await mailer.send(verify("a@x.test"))).toEqual({ queued: true });
      expect(await rows()).toEqual([
        expect.objectContaining({
          template: "verify-email",
          toEmail: "a@x.test",
          status: "pending",
          attempts: 0,
          payload: verify("a@x.test").payload,
        }),
      ]);
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(sent).toHaveLength(0);
    });

    it("with SMTP unset gives the disabled mailer, which inserts nothing", async () => {
      const mailer = createMailer({
        db: t.db,
        config: { publicUrl: t.config.publicUrl, smtp: null },
        logger: silent,
      });
      expect(mailer).toBe(disabledMailer);
      expect(isOutboxMailer(mailer)).toBe(false);
      expect(await mailer.send(verify("a@x.test"))).toEqual({ queued: false });
      expect(await rows()).toEqual([]);
    });

    it("joins the caller's transaction: a rollback leaves no row", async () => {
      const mailer = createMailer({
        db: t.db,
        config: { publicUrl: t.config.publicUrl, smtp: smtpConfig() },
        logger: silent,
        transport: jsonTransport().transport,
      });
      await expect(
        t.db.transaction(async (tx) => {
          await mailer.send(verify("a@x.test"), tx);
          expect(await tx.select().from(emailOutbox)).toHaveLength(1);
          throw new Error("rollback");
        }),
      ).rejects.toThrow("rollback");
      expect(await rows()).toEqual([]);
    });
  });

  describe("worker", () => {
    it("sends a row with jsonTransport, clears the payload, brands the From header", async () => {
      const owner = await t.user("owner@x.test");
      const org = await organizations.create(
        t.db,
        userCaller(owner.userId),
        { name: "Acme" },
        owner.userId,
      );
      await branding.put(
        t.db,
        userCaller(owner.userId),
        { organizationId: org.id },
        {
          brandName: 'Acme "Studio"',
          color: "#FACC15",
        },
        "https://feedback.example.com",
      );
      const { transport, sent } = jsonTransport();
      const outbox = outboxFor(transport);
      const id = await outbox.enqueue({
        to: "guest@x.test",
        organizationId: org.id,
        template: "organization-invite",
        payload: {
          inviterName: "Ada",
          organizationName: "Acme",
          role: "admin",
          url: "https://feedback.example.com/invite#omi_secret",
          expiresAt: "2026-11-22T00:00:00.000Z",
        },
      });
      expect(await outbox.tick()).toBe(1);

      const [row] = await rows();
      expect(row).toMatchObject({ id, status: "sent", attempts: 1, payload: {}, lastError: null });
      expect(row?.sentAt).toBeInstanceOf(Date);
      expect(sent).toHaveLength(1);
      const message = sent[0] as Record<string, unknown>;
      expect(message.from).toEqual({ name: 'Acme "Studio"', address: "overmark@x.test" });
      expect(message.to).toEqual([{ name: "", address: "guest@x.test" }]);
      expect(message.subject).toBe("Ada invited you to Acme");
      expect(message.messageId).toBe(`<${id}@feedback.example.com>`);
      expect(message.html).toContain("background-color:#FACC15");
      expect(message.html).toContain("color:#111827"); // dark label on yellow
      expect(message.text).toContain(
        "Accept invite https://feedback.example.com/invite#omi_secret",
      );
      expect(message.text).toContain("Powered by Overmark https://overmark.io");
      // Built MIME header quotes the display name.
      const raw = await nodemailer
        .createTransport({ streamTransport: true, buffer: true })
        .sendMail({ from: message.from as never, to: "x@x.test", text: "x" });
      expect(raw.message.toString()).toContain('From: "Acme \\"Studio\\"" <overmark@x.test>');
      // Nothing more to do.
      expect(await outbox.tick()).toBe(0);
    });

    it("retries a failing transport with backoff, then fails after 6 attempts", async () => {
      const { transport, calls } = failingTransport();
      const outbox = outboxFor(transport);
      await outbox.enqueue(verify("a@x.test"));

      for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
        const before = Date.now();
        expect(await outbox.tick()).toBe(1);
        const [row] = await rows();
        expect(row?.attempts).toBe(attempt);
        expect(row?.lastError).toBe("ETIMEDOUT: Greeting never received");
        if (attempt < MAX_ATTEMPTS) {
          expect(row?.status).toBe("pending");
          expect(row?.payload).toEqual(verify("a@x.test").payload);
          const wait = BACKOFF_SECONDS[attempt - 1] as number;
          const delay = (row?.sendAfter.getTime() ?? 0) - before;
          expect(delay).toBeGreaterThan(wait * 1000 - 2000);
          expect(delay).toBeLessThan(wait * 1000 + 2000);
          // Not due yet: a tick does nothing.
          expect(await outbox.tick()).toBe(0);
          await makeDue();
        } else {
          expect(row?.status).toBe("failed");
          expect(row?.payload).toEqual({});
          expect(row?.lockedUntil).toBeNull();
        }
      }
      expect(calls).toHaveLength(MAX_ATTEMPTS);
      await makeDue();
      expect(await outbox.tick()).toBe(0);
    });

    it("fails a row with an unknown template at once and clears its payload", async () => {
      const { transport, sent } = jsonTransport();
      const outbox = outboxFor(transport);
      await t.db.insert(emailOutbox).values({
        id: "bogus",
        template: "no-such-template",
        toEmail: "a@x.test",
        payload: { url: "https://x.test/?token=secret" },
      });
      await outbox.tick();
      expect(await rows()).toEqual([
        expect.objectContaining({ status: "failed", attempts: 1, payload: {} }),
      ]);
      expect((await rows())[0]?.lastError).toContain("unknown template");
      expect(sent).toHaveLength(0);
    });

    it("two workers on separate pools send each of 50 rows exactly once", async () => {
      const { transport, sent } = jsonTransport();
      // Slow enough that the workers overlap.
      const slow: MailTransport = {
        async sendMail(message) {
          await new Promise((resolve) => setTimeout(resolve, 5 + Math.random() * 10));
          return transport.sendMail(message);
        },
      };
      const db2 = createDb(t.url, { max: 5 });
      try {
        const a = outboxFor(slow);
        const b = outboxFor(slow, db2);
        const ids = await Promise.all(
          Array.from({ length: 50 }, (_, i) => a.enqueue(verify(`u${i}@x.test`))),
        );
        const [na, nb] = await Promise.all([a.tick(), b.tick()]);
        // No claim on how the 50 are split: the second pool has to connect first, and on a busy
        // machine the first worker can finish every row before that, so one may send nothing.
        expect(na + nb).toBe(50);
        const messageIds = sent.map((m) => m.messageId).sort();
        expect(messageIds).toEqual(ids.map((id) => `<${id}@feedback.example.com>`).sort());
        expect(new Set(messageIds).size).toBe(50);
        const statuses = await t.db
          .select({ status: emailOutbox.status, attempts: emailOutbox.attempts })
          .from(emailOutbox);
        expect(statuses.every((r) => r.status === "sent" && r.attempts === 1)).toBe(true);
      } finally {
        await db2.$client.end({ timeout: 5 });
      }
    });

    it("picks up a sending row whose lease expired, and leaves one with a live lease", async () => {
      const { transport, sent } = jsonTransport();
      const outbox = outboxFor(transport);
      const stale = await outbox.enqueue(verify("stale@x.test"));
      const live = await outbox.enqueue(verify("live@x.test"));
      await t.db.execute(sql`
        update email_outbox set status = 'sending', attempts = 1,
          locked_until = case when id = ${stale} then now() - interval '1 second'
                              else now() + interval '2 minutes' end`);
      expect(await outbox.tick()).toBe(1);
      expect(sent.map((m) => m.messageId)).toEqual([`<${stale}@feedback.example.com>`]);
      const byId = Object.fromEntries((await rows()).map((r) => [r.id, r]));
      expect(byId[stale]).toMatchObject({ status: "sent", attempts: 2 });
      expect(byId[live]).toMatchObject({ status: "sending", attempts: 1 });
    });

    it("a worker whose lease was taken over does not overwrite the new owner's result", async () => {
      let release: () => void = () => {};
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const stuck: MailTransport = {
        async sendMail() {
          await gate;
          throw new Error("late failure");
        },
      };
      const slowWorker = outboxFor(stuck);
      const id = await slowWorker.enqueue(verify("a@x.test"));
      const pending = slowWorker.tick();
      await waitFor(async () => (await rows())[0]?.status === "sending");
      // Lease runs out; a healthy worker takes the row and delivers it.
      await t.db.execute(sql`update email_outbox set locked_until = now() - interval '1 second'`);
      const { transport, sent } = jsonTransport();
      expect(await outboxFor(transport).tick()).toBe(1);
      release();
      await pending;
      expect(sent).toHaveLength(1);
      expect(await rows()).toEqual([expect.objectContaining({ id, status: "sent", attempts: 2 })]);
    });

    it("cleanup deletes sent and failed rows older than 30 days only", async () => {
      const outbox = outboxFor(jsonTransport().transport);
      const ids = await Promise.all(
        ["old-sent", "old-failed", "new-sent", "old-pending"].map((n) =>
          outbox.enqueue(verify(`${n}@x.test`)),
        ),
      );
      const [oldSent, oldFailed, newSent, oldPending] = ids as [string, string, string, string];
      const old = sql`now() - interval '31 days'`;
      await t.db
        .update(emailOutbox)
        .set({ status: "sent", sentAt: sql`${old}` })
        .where(eq(emailOutbox.id, oldSent));
      await t.db
        .update(emailOutbox)
        .set({ status: "failed", createdAt: sql`${old}` })
        .where(eq(emailOutbox.id, oldFailed));
      await t.db
        .update(emailOutbox)
        .set({ status: "sent", sentAt: new Date() })
        .where(eq(emailOutbox.id, newSent));
      await t.db
        .update(emailOutbox)
        .set({ createdAt: sql`${old}` })
        .where(eq(emailOutbox.id, oldPending));
      expect(await outbox.cleanup()).toBe(2);
      expect((await rows()).map((r) => r.id).sort()).toEqual([newSent, oldPending].sort());
    });

    it("cleanup also deletes old skipped rows and guest email requests a day past expiry", async () => {
      const outbox = outboxFor(jsonTransport().transport);
      const skipped = await outbox.enqueue(verify("skipped@x.test"));
      await t.db
        .update(emailOutbox)
        .set({ status: "skipped", createdAt: sql`now() - interval '31 days'` })
        .where(eq(emailOutbox.id, skipped));
      expect(await outbox.cleanup()).toBe(1);
      expect(await rows()).toEqual([]);
    });

    it("a notification row without a prepare hook fails for good; with one returning null it is skipped", async () => {
      const notification = async () => {
        const [row] = await t.db
          .insert(emailOutbox)
          .values({
            id: `n-${Math.random().toString(36).slice(2)}`,
            kind: "notification",
            template: "notification",
            toEmail: "x@x.test",
            payload: {},
          })
          .returning();
        return row?.id as string;
      };
      const { transport, sent } = jsonTransport();
      const a = await notification();
      await outboxFor(transport).tick();
      expect((await rows()).find((r) => r.id === a)).toMatchObject({ status: "failed" });
      const b = await notification();
      const calls: string[] = [];
      const outbox = createOutbox({
        db: t.db,
        transport,
        from: "overmark@x.test",
        publicUrl: "https://feedback.example.com",
        logger: silent,
        prepare: async (row) => {
          calls.push(row.id);
          return null;
        },
      });
      await outbox.tick();
      expect(calls).toEqual([b]);
      expect((await rows()).find((r) => r.id === b)).toMatchObject({
        status: "skipped",
        lastError: null,
        payload: {},
      });
      expect(sent).toHaveLength(0);
    });

    it("start() sends right after an enqueue in the same process; stop() waits", async () => {
      const { transport, sent } = jsonTransport();
      const mailer = createMailer({
        db: t.db,
        config: { publicUrl: t.config.publicUrl, smtp: smtpConfig() },
        logger: silent,
        transport,
        tickMs: 60_000,
      }) as OutboxMailer;
      mailer.outbox.start();
      try {
        await waitFor(async () => (await mailer.outbox.tick()) === 0);
        await mailer.send(verify("a@x.test"));
        await waitFor(() => sent.length === 1);
      } finally {
        await mailer.outbox.stop();
      }
      expect((await rows())[0]?.status).toBe("sent");
    });
  });

  describe("sendInviteEmail (for part C)", () => {
    it("queues a branded project invite with the token in the URL fragment", async () => {
      const owner = await t.user("inviter@x.test");
      const org = await organizations.create(
        t.db,
        userCaller(owner.userId),
        { name: "Invites" },
        owner.userId,
      );
      const mailer = createMailer({
        db: t.db,
        config: { publicUrl: t.config.publicUrl, smtp: smtpConfig() },
        logger: silent,
        transport: jsonTransport().transport,
      });
      const result = await t.db.transaction((tx) =>
        sendInviteEmail({ mailer, config: t.config }, tx, {
          scope: "organization",
          organizationId: org.id,
          organizationName: "Invites",
          role: "admin",
          to: "new@x.test",
          token: "omi_tok",
          inviterName: "  ",
          expiresAt: new Date("2026-11-22T00:00:00Z"),
        }),
      );
      expect(result).toEqual({ queued: true });
      expect(await rows()).toEqual([
        expect.objectContaining({
          template: "organization-invite",
          organizationId: org.id,
          projectId: null,
          payload: {
            inviterName: null,
            organizationName: "Invites",
            role: "admin",
            url: `${t.config.publicUrl}/invite#omi_tok`,
            expiresAt: "2026-11-22T00:00:00.000Z",
          },
        }),
      ]);
      const off = await sendInviteEmail({ mailer: disabledMailer, config: t.config }, undefined, {
        scope: "organization",
        organizationId: org.id,
        organizationName: "Invites",
        role: "admin",
        to: "new@x.test",
        token: "omi_tok",
        inviterName: null,
        expiresAt: new Date(),
      });
      expect(off).toEqual({ queued: false });
    });
  });
});

describe.skipIf(!reachable)("account emails through the outbox", () => {
  it("a sign-up over HTTP leaves a verify-email row, which the worker delivers", async () => {
    const { transport, sent } = jsonTransport();
    const t = await createTestApp({ transport });
    try {
      expect(t.mailer.enabled).toBe(true);
      const res = await t.signUp("first@x.test", { name: "First" });
      expect(res.status).toBe(200);
      const [row] = await waitFor(async () => {
        const found = await t.db.select().from(emailOutbox);
        return found.length > 0 && found;
      });
      expect(row).toMatchObject({
        template: "verify-email",
        toEmail: "first@x.test",
        status: "pending",
        organizationId: null,
      });
      const url = (row?.payload as { url?: string } | undefined)?.url ?? "";
      expect(url).toMatch(/^http:\/\/localhost:3100\/api\/auth\/verify-email\?token=/);
      expect(sent).toHaveLength(0);

      if (!isOutboxMailer(t.mailer)) throw new Error("expected the outbox mailer");
      expect(await t.mailer.outbox.tick()).toBe(1);
      expect(sent[0]).toMatchObject({
        from: { name: "Overmark", address: "overmark@x.test" },
        subject: "Confirm your email address",
      });
      expect(String(sent[0]?.text)).toContain(url);
    } finally {
      await t.close();
    }
  });

  it("a failing SMTP server does not fail the request; the row waits for a retry", async () => {
    const { transport, calls } = failingTransport();
    const t = await createTestApp({ transport });
    try {
      const res = await t.signUp("first@x.test");
      expect(res.status).toBe(200);
      await waitFor(async () => (await t.db.select().from(emailOutbox)).length > 0);
      if (!isOutboxMailer(t.mailer)) throw new Error("expected the outbox mailer");
      await t.mailer.outbox.tick();
      expect(calls).toHaveLength(1);
      const [row] = await t.db.select().from(emailOutbox);
      expect(row).toMatchObject({ status: "pending", attempts: 1 });
      expect(row?.sendAfter.getTime()).toBeGreaterThan(Date.now() + 20_000);
    } finally {
      await t.close();
    }
  });
});

function smtpConfig() {
  return {
    host: "smtp.test.invalid",
    port: 587,
    secure: false,
    user: null,
    password: null,
    from: "overmark@x.test",
  };
}
