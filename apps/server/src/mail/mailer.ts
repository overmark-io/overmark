import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Db } from "@overmark/db";
import nodemailer from "nodemailer";
import type { Config, SmtpConfig } from "../config";
import type { Logger } from "../logger";
import { createPrepare } from "../notifications/digest";
import { createOutbox, type MailTransport, type Outbox } from "./outbox";
import { disabledMailer, type Mailer } from "./types";

export interface OutboxMailer extends Mailer {
  readonly enabled: true;
  /** The worker behind this mailer; `index.ts` starts and stops it. */
  readonly outbox: Outbox;
}

export function createSmtpTransport(smtp: SmtpConfig): MailTransport {
  return nodemailer.createTransport({
    host: smtp.host,
    port: smtp.port,
    secure: smtp.secure,
    auth: smtp.user ? { user: smtp.user, pass: smtp.password ?? "" } : undefined,
    // Fail fast so a dead server costs one retry slot, not minutes of a held lease.
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    socketTimeout: 30_000,
  });
}

/** The sender of captured mail (dashboard design SA11). */
export const CAPTURE_FROM = "overmark@localhost";

/**
 * Local runs and browser tests (dashboard design SA11): each rendered message is written to
 * `<dir>/<send time ms>-<outbox id>.json` as `{ to, subject, text, html }` instead of being sent.
 * The outbox id comes from the Message-ID the worker sets (`<id@host>`).
 */
export function createCaptureTransport(dir: string): MailTransport {
  mkdirSync(dir, { recursive: true });
  return {
    async sendMail(message) {
      const id = /^<([^@>]+)@/.exec(String(message.messageId ?? ""))?.[1] ?? "message";
      const body = {
        to: String(message.to ?? ""),
        subject: String(message.subject ?? ""),
        text: String(message.text ?? ""),
        html: String(message.html ?? ""),
      };
      writeFileSync(join(dir, `${Date.now()}-${id}.json`), JSON.stringify(body, null, 2));
      return { messageId: message.messageId };
    },
  };
}

/**
 * The outbox-backed mailer when SMTP or mail capture is configured, else `disabledMailer`.
 * `transport` replaces SMTP in tests.
 */
export function createMailer(deps: {
  db: Db;
  /** With `authSecret`, notification rows are built at send time (notifications design §2.3). */
  config: Pick<Config, "smtp" | "publicUrl"> &
    Partial<Pick<Config, "mailCaptureDir" | "authSecret">>;
  logger: Logger;
  transport?: MailTransport;
  tickMs?: number;
}): Mailer | OutboxMailer {
  const { smtp, mailCaptureDir } = deps.config;
  if (!smtp && !mailCaptureDir) return disabledMailer;
  const transport =
    deps.transport ??
    (smtp ? createSmtpTransport(smtp) : createCaptureTransport(mailCaptureDir ?? ""));
  const outbox = createOutbox({
    db: deps.db,
    transport,
    from: smtp?.from ?? CAPTURE_FROM,
    publicUrl: deps.config.publicUrl,
    logger: deps.logger,
    tickMs: deps.tickMs,
    prepare: deps.config.authSecret
      ? createPrepare({
          db: deps.db,
          publicUrl: deps.config.publicUrl,
          authSecret: deps.config.authSecret,
        })
      : undefined,
  });
  return {
    enabled: true,
    outbox,
    async send(message, tx) {
      await outbox.enqueue(message, tx);
      // Inside a caller's transaction the row is visible only after commit; the regular tick
      // picks it up then.
      if (!tx) outbox.poke();
      return { queued: true };
    },
  };
}

export function isOutboxMailer(mailer: Mailer): mailer is OutboxMailer {
  return mailer.enabled && "outbox" in mailer;
}
