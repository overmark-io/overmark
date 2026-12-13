import { schema } from "@overmark/db";
import { sql } from "drizzle-orm";
import nodemailer from "nodemailer";
import { isOutboxMailer } from "../mail/mailer";
import type { MailTransport } from "../mail/outbox";
import type { TestApp } from "./harness";
import type { World } from "./world";
import { createWorld } from "./world";

// Shared helpers of the notification integration tests (notifications design §10.2).

export interface SentMail {
  to: string;
  subject: string;
  html: string;
  text: string;
  headers: Record<string, string>;
  messageId: string;
}

/** Nodemailer's jsonTransport, keeping each built message; `fail` makes sends throw. */
export function recordingTransport() {
  const inner = nodemailer.createTransport({ jsonTransport: true });
  const sent: SentMail[] = [];
  const state = { fail: false, calls: 0 };
  const transport: MailTransport = {
    async sendMail(message) {
      state.calls++;
      if (state.fail) {
        throw Object.assign(new Error("Greeting never received"), { code: "ETIMEDOUT" });
      }
      const info = await inner.sendMail(message);
      const parsed = JSON.parse(info.message) as {
        to: { address: string }[];
        subject: string;
        html: string;
        text: string;
        headers: Record<string, string>;
        messageId: string;
      };
      sent.push({
        to: parsed.to.map((a) => a.address).join(", "),
        subject: parsed.subject,
        html: parsed.html,
        text: parsed.text,
        headers: parsed.headers ?? {},
        messageId: parsed.messageId,
      });
      return info;
    },
  };
  return { transport, sent, state };
}

export interface NotifyWorld extends World {
  sent: SentMail[];
  state: { fail: boolean; calls: number };
  /** Makes every pending row due, runs the worker once, returns the mails sent by this tick. */
  flush(): Promise<SentMail[]>;
  to(email: string): SentMail[];
  rows(): Promise<(typeof schema.emailOutbox.$inferSelect)[]>;
  items(): Promise<(typeof schema.notificationItem.$inferSelect)[]>;
}

/**
 * The populated world with the real outbox mailer (SMTP configured, jsonTransport), every user
 * verified, and NOTIFY_DIGEST_SECONDS from `env` (default 0).
 */
export async function createNotifyWorld(env: Record<string, string> = {}): Promise<NotifyWorld> {
  const { transport, sent, state } = recordingTransport();
  // Built with email off (sign-in would need verified addresses), then every user verified and
  // the app rebuilt over the same database with the outbox mailer.
  const w = await createWorld();
  await w.t.db.update(schema.user).set({ emailVerified: true });
  w.t = w.t.rebuild({ transport, env: { NOTIFY_DIGEST_SECONDS: "0", ...env } });
  const nw = w as NotifyWorld;
  nw.sent = sent;
  nw.state = state;
  nw.flush = async () => {
    const before = sent.length;
    await makeDue(w.t);
    const mailer = w.t.mailer;
    if (!isOutboxMailer(mailer)) throw new Error("not the outbox mailer");
    await mailer.outbox.tick();
    return sent.slice(before);
  };
  nw.to = (email) => sent.filter((m) => m.to === email);
  nw.rows = () => w.t.db.select().from(schema.emailOutbox);
  nw.items = () => w.t.db.select().from(schema.notificationItem);
  return nw;
}

export async function makeDue(t: TestApp) {
  await t.db.execute(sql`update email_outbox set send_after = now() where status = 'pending'`);
}

/** A chunked body (no Content-Length) of 1 MiB starting with `prefix`; counts reads. */
export function endlessBody(sent: { bytes: number }, prefix = "List-Unsubscribe=One-Click&x=") {
  const chunk = new TextEncoder().encode("a".repeat(4096));
  let first = true;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (sent.bytes >= 1024 * 1024) return controller.close();
      const next = first ? new TextEncoder().encode(prefix) : chunk;
      first = false;
      sent.bytes += next.length;
      controller.enqueue(next);
    },
  });
}
