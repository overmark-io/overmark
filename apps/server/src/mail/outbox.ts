import { type Db, type DbOrTx, newId, schema } from "@overmark/db";
import { and, eq, sql } from "drizzle-orm";
import type { SendMailOptions } from "nodemailer";
import type { Logger } from "../logger";
import { safeError } from "../safe-error";
import { resolveBranding } from "../services/branding";
import { fromHeader, renderEmail, TEMPLATES } from "./render";
import type { EmailMessage, OutgoingEmail } from "./types";

// Postgres outbox (design §9.2). Requests only insert rows; this worker claims them with
// FOR UPDATE SKIP LOCKED plus a lease, so any number of server processes can run it. Delivery
// is at least once: a crash after the SMTP server accepted but before the row is marked sent
// resends once the lease runs out.

const { emailOutbox } = schema;

export const MAX_ATTEMPTS = 6;
/** Wait after failed attempt n (1-based) before the next one. */
export const BACKOFF_SECONDS = [30, 120, 600, 3600, 6 * 3600] as const;
export const LEASE_SECONDS = 120;
export const BATCH_SIZE = 10;
export const RETENTION_DAYS = 30;

const TICK_MS = 5000;
const CLEANUP_MS = 60 * 60 * 1000;

/** What the worker needs from Nodemailer; tests pass a fake or `jsonTransport`. */
export interface MailTransport {
  sendMail(message: SendMailOptions): Promise<unknown>;
  close?(): void;
}

/**
 * A notification row turned into an email at send time (notifications design §2.2–2.3): the
 * recipient's current address, the branding target, the in-memory message and extra headers.
 */
export interface Prepared {
  to: string;
  target: { organizationId: string | null; projectId: string | null };
  message: EmailMessage;
  headers: Record<string, string>;
}

/** What `prepare` gets: the claimed row's identity and branding target. */
export interface PrepareRow {
  id: string;
  organizationId: string | null;
  projectId: string | null;
}

export interface OutboxDeps {
  db: Db;
  transport: MailTransport;
  /** Bare sender address (SMTP_FROM); the display name is the brand name. */
  from: string;
  /** Message-IDs are `<row id@host of PUBLIC_URL>`. */
  publicUrl: string;
  logger: Logger;
  tickMs?: number;
  /**
   * Builds a `kind = 'notification'` row at send time (§2.3), on every attempt; null = nothing
   * left to tell, the row ends as `skipped`. Without it such rows fail permanently.
   */
  prepare?: (row: PrepareRow) => Promise<Prepared | null>;
}

export interface Outbox {
  /** Inserts one pending row, inside `tx` when given. Sends nothing. */
  enqueue(message: OutgoingEmail, tx?: DbOrTx): Promise<string>;
  /** Claims and sends due rows until none are left; resolves with how many were processed. */
  tick(): Promise<number>;
  /** Runs a tick soon (after an enqueue in this process). No-op unless started. */
  poke(): void;
  /**
   * Deletes sent, failed and skipped rows older than the retention period, and guest email
   * requests expired more than a day ago.
   */
  cleanup(): Promise<number>;
  start(): void;
  /** Stops the timers and waits for a running tick; call before closing the pool. */
  stop(): Promise<void>;
}

type Row = typeof emailOutbox.$inferSelect;

/** A deterministic failure (bad template, render error): retrying cannot help. */
export class RenderError extends Error {
  override name = "RenderError";
}

/** Short, single-line error for `last_error` and logs; never the payload. */
function describe(error: unknown): string {
  if (!(error instanceof Error)) return String(error).slice(0, 500);
  const safe = safeError(error);
  const response = (error as { responseCode?: number }).responseCode;
  return [safe.code, response, safe.message]
    .filter(Boolean)
    .join(": ")
    .replace(/\s+/g, " ")
    .slice(0, 500);
}

export function backoffSeconds(attempts: number): number {
  return BACKOFF_SECONDS[Math.min(attempts, BACKOFF_SECONDS.length) - 1] ?? BACKOFF_SECONDS[0];
}

export function createOutbox(deps: OutboxDeps): Outbox {
  const { db, transport, from, logger } = deps;
  const log = logger.child({ component: "outbox" });
  const host = new URL(deps.publicUrl).hostname;
  const tickMs = deps.tickMs ?? TICK_MS;

  let started = false;
  let timer: NodeJS.Timeout | undefined;
  let cleanupTimer: NodeJS.Timeout | undefined;
  let running: Promise<number> | undefined;
  let again = false;

  async function claim(): Promise<Row[]> {
    const rows = await db.execute<Record<string, unknown>>(sql`
      UPDATE email_outbox
      SET status = 'sending', attempts = attempts + 1,
          locked_until = now() + make_interval(secs => ${LEASE_SECONDS})
      WHERE id IN (
        SELECT id FROM email_outbox
        WHERE (status = 'pending' AND send_after <= now())
           OR (status = 'sending' AND locked_until < now())
        ORDER BY send_after
        LIMIT ${BATCH_SIZE}
        FOR UPDATE SKIP LOCKED)
      RETURNING id, kind, template, to_email, payload, organization_id, project_id, attempts,
                dedupe_key`);
    return rows.map((r) => ({
      id: r.id as string,
      kind: r.kind as string,
      template: r.template as string,
      toEmail: r.to_email as string,
      payload: r.payload,
      organizationId: (r.organization_id as string | null) ?? null,
      projectId: (r.project_id as string | null) ?? null,
      attempts: r.attempts as number,
      dedupeKey: (r.dedupe_key as string | null) ?? null,
    })) as Row[];
  }

  /** Only touches the row if no other worker re-claimed it after our lease ran out. */
  const ours = (row: Row) =>
    and(
      eq(emailOutbox.id, row.id),
      eq(emailOutbox.status, "sending"),
      eq(emailOutbox.attempts, row.attempts),
    );

  /**
   * Ends the row with `status` and, for a notification row, deletes its items in the same
   * transaction (§1.3), so a crash cannot leave items on a finished row (review R5). False when
   * another worker re-claimed the row after our lease ran out.
   */
  async function finish(
    row: Row,
    status: "sent" | "skipped" | "failed",
    lastError: string | null,
  ): Promise<boolean> {
    return db.transaction(async (tx) => {
      const done = await tx
        .update(emailOutbox)
        .set({
          status,
          payload: {},
          lockedUntil: null,
          lastError,
          ...(status === "sent" ? { sentAt: new Date() } : {}),
        })
        .where(ours(row))
        .returning({ id: emailOutbox.id });
      if (done.length === 0) return false;
      if (row.kind === "notification") {
        await tx.execute(sql`delete from notification_item where outbox_id = ${row.id}`);
      }
      return true;
    });
  }

  async function markSent(row: Row) {
    await finish(row, "sent", null);
  }

  async function markSkipped(row: Row) {
    await finish(row, "skipped", null);
    log.info({ id: row.id, attempts: row.attempts }, "notification skipped");
  }

  /**
   * Puts a failed row back to `pending` after its backoff. A notification row whose digest key
   * has gained a new pending row while it was `sending` (§1.2) cannot go back (the partial unique
   * index allows one pending row per key): its items move to that row, which carries them, and
   * this row ends as `skipped` (review R1). Returns where the items went.
   */
  async function retryLater(row: Row, error: string, wait: number) {
    for (let attempt = 0; ; attempt++) {
      try {
        return await db.transaction(async (tx) => {
          const mine = await tx
            .select({ id: emailOutbox.id })
            .from(emailOutbox)
            .where(ours(row))
            .for("update");
          if (mine.length === 0) return { merged: null as string | null, ours: false };
          if (row.kind === "notification" && row.dedupeKey) {
            const [other] = await tx
              .select({ id: emailOutbox.id })
              .from(emailOutbox)
              .where(
                and(eq(emailOutbox.dedupeKey, row.dedupeKey), eq(emailOutbox.status, "pending")),
              )
              .for("update");
            if (other) {
              await tx.execute(sql`
                update notification_item i set outbox_id = ${other.id}
                where i.outbox_id = ${row.id}
                  and not exists (
                    select 1 from notification_item x
                    where x.outbox_id = ${other.id} and x.event_id = i.event_id
                      and x.reason = i.reason and x.person_type = i.person_type
                      and x.person_id = i.person_id)`);
              await tx.execute(sql`delete from notification_item where outbox_id = ${row.id}`);
              await tx
                .update(emailOutbox)
                .set({ status: "skipped", payload: {}, lockedUntil: null, lastError: error })
                .where(eq(emailOutbox.id, row.id));
              return { merged: other.id as string | null, ours: true };
            }
          }
          await tx
            .update(emailOutbox)
            .set({
              status: "pending",
              lockedUntil: null,
              lastError: error,
              sendAfter: sql`now() + make_interval(secs => ${wait})`,
            })
            .where(eq(emailOutbox.id, row.id));
          return { merged: null as string | null, ours: true };
        });
      } catch (err) {
        // A digest row for the same key was inserted and committed while we checked: merge
        // into it on the next round.
        const code =
          (err as { code?: string; cause?: { code?: string } }).code ??
          (err as { cause?: { code?: string } }).cause?.code;
        if (code !== "23505" || attempt >= 2) throw err;
      }
    }
  }

  async function markFailed(row: Row, error: string, permanent: boolean) {
    if (permanent || row.attempts >= MAX_ATTEMPTS) {
      await finish(row, "failed", error);
      log.error(
        { id: row.id, template: row.template, attempts: row.attempts, err: error },
        "email failed for good",
      );
      return;
    }
    const wait = backoffSeconds(row.attempts);
    const result = await retryLater(row, error, wait);
    if (result.merged) {
      log.warn(
        {
          id: row.id,
          template: row.template,
          attempts: row.attempts,
          into: result.merged,
          err: error,
        },
        "email not sent, its items joined the next pending digest",
      );
      return;
    }
    log.warn(
      {
        id: row.id,
        template: row.template,
        attempts: row.attempts,
        retryInSeconds: wait,
        err: error,
      },
      "email not sent, will retry",
    );
  }

  async function deliver(row: Row): Promise<void> {
    // A worker stopped mid-way through the last attempt: the lease ran out, give up.
    if (row.attempts > MAX_ATTEMPTS) {
      await markFailed(row, "gave up: the final attempt did not finish", true);
      return;
    }
    let rendered: Awaited<ReturnType<typeof renderEmail>>;
    let brandName: string;
    let to = row.toEmail;
    let headers: Record<string, string> = {};
    try {
      let message: EmailMessage;
      let target = { organizationId: row.organizationId, projectId: row.projectId };
      if (row.kind === "notification") {
        // Built now, from the recipient's access as it is now, on every attempt (§2.3).
        if (!deps.prepare) throw new RenderError("notification rows need a prepare hook");
        const prepared = await deps.prepare({
          id: row.id,
          organizationId: row.organizationId,
          projectId: row.projectId,
        });
        if (prepared === null) {
          await markSkipped(row);
          return;
        }
        message = prepared.message;
        target = prepared.target;
        to = prepared.to;
        headers = prepared.headers;
      } else {
        if (!(TEMPLATES as readonly string[]).includes(row.template)) {
          throw new RenderError(`unknown template "${row.template}"`);
        }
        message = { template: row.template, payload: row.payload } as EmailMessage;
      }
      const branding = await resolveBranding(db, target, { publicUrl: deps.publicUrl });
      brandName = branding.brandName;
      rendered = await renderEmail(message, branding, deps.publicUrl).catch((error: unknown) => {
        throw new RenderError(describe(error));
      });
    } catch (error) {
      // Rendering is deterministic, so retrying cannot help; a database error can.
      await markFailed(row, describe(error), error instanceof RenderError);
      return;
    }
    try {
      await transport.sendMail({
        from: fromHeader(brandName, from),
        to,
        subject: rendered.subject,
        html: rendered.html,
        text: rendered.text,
        messageId: `<${row.id}@${host}>`,
        headers: { "Auto-Submitted": "auto-generated", ...headers },
      });
    } catch (error) {
      await markFailed(row, describe(error), false);
      return;
    }
    await markSent(row);
    log.info({ id: row.id, template: row.template, attempts: row.attempts }, "email sent");
  }

  async function runTick(): Promise<number> {
    let total = 0;
    for (;;) {
      const rows = await claim();
      // Sent in parallel so one slow server cannot hold the batch past its lease.
      await Promise.all(
        rows.map((row) =>
          deliver(row).catch((error: unknown) =>
            log.error({ id: row.id, err: describe(error) }, "could not update an outbox row"),
          ),
        ),
      );
      total += rows.length;
      if (rows.length < BATCH_SIZE) return total;
    }
  }

  function tick(): Promise<number> {
    if (running) {
      again = true;
      return running;
    }
    running = (async () => {
      let total = 0;
      try {
        do {
          again = false;
          total += await runTick();
        } while (again && started);
      } finally {
        running = undefined;
      }
      return total;
    })();
    return running;
  }

  function schedule(ms: number) {
    if (!started) return;
    clearTimeout(timer);
    timer = setTimeout(() => {
      void tick()
        .catch((error: unknown) => log.error({ err: describe(error) }, "outbox tick failed"))
        .finally(() => schedule(tickMs));
    }, ms);
    timer.unref();
  }

  async function cleanup(): Promise<number> {
    const rows = await db.execute(sql`
      DELETE FROM email_outbox
      WHERE status IN ('sent', 'failed', 'skipped')
        AND coalesce(sent_at, created_at) < now() - make_interval(days => ${RETENTION_DAYS})
      RETURNING id`);
    if (rows.length > 0) log.info({ deleted: rows.length }, "old outbox rows deleted");
    // Guest email codes and confirmations (notifications design §4.2), a day after expiry.
    await db.execute(
      sql`DELETE FROM guest_email_request WHERE expires_at < now() - interval '1 day'`,
    );
    return rows.length;
  }

  return {
    async enqueue(message, tx) {
      const id = newId();
      await (tx ?? db).insert(emailOutbox).values({
        id,
        template: message.template,
        toEmail: message.to.trim(),
        payload: message.payload,
        organizationId: message.organizationId ?? null,
        projectId: message.projectId ?? null,
      });
      return id;
    },
    tick,
    poke() {
      if (started && !running) schedule(0);
      else if (running) again = true;
    },
    cleanup,
    start() {
      if (started) return;
      started = true;
      schedule(0);
      cleanupTimer = setInterval(() => {
        void cleanup().catch((error: unknown) =>
          log.error({ err: describe(error) }, "outbox cleanup failed"),
        );
      }, CLEANUP_MS);
      cleanupTimer.unref();
    },
    async stop() {
      started = false;
      clearTimeout(timer);
      clearInterval(cleanupTimer);
      await running?.catch(() => {});
      transport.close?.();
    },
  };
}
