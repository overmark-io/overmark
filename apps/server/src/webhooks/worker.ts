import type { Db, Tx } from "@overmark/db";
import { WEBHOOK_LIMITS } from "@overmark/shared/limits";
import { sql } from "drizzle-orm";
import type { Logger } from "../logger";
import { safeError } from "../safe-error";
import { record, SYSTEM_CALLER } from "../services/audit";
import { createSender, type Send, type SendResult } from "./deliver";
import { isFinalAttempt, retryDelaySeconds, shouldAutoDisable } from "./schedule";
import { decryptSecret, SecretUnreadableError } from "./secrets";
import { signatureHeader } from "./sign";
import type { Resolver, WebhookPolicy } from "./ssrf";

// The webhook worker (MCP and webhooks design §3.4), shaped like the email outbox. A tick runs 8
// lanes; each lane claims the endpoint whose due delivery is oldest (`FOR NO KEY UPDATE SKIP
// LOCKED`, then a 60 s lease on the endpoint) with that delivery, sends it outside any
// transaction and claims again, so one slow receiver holds up only its own lane (review S3). At
// most one request is in flight per endpoint, and an endpoint whose attempt failed is paused
// (`paused_until`, its delivery's backoff up to 5 minutes) instead of being tried every tick. Every update of a claimed delivery is
// guarded by id + `sending` + attempts, so a row re-claimed after its lease ran out is never
// finished twice. Delivery is at least once.

const TICK_MS = 2000;
const POKE_MS = 500;
const CLEANUP_MS = 60 * 60 * 1000;

export interface WebhookWorkerDeps {
  db: Db;
  logger: Logger;
  /** `AUTH_SECRET` (the secrets' key), the version for the User-Agent, the SSRF policy. */
  config: { authSecret: string; version: string; webhooks: WebhookPolicy };
  /** Replaces the HTTP sender (tests). */
  send?: Send;
  /** DNS for the default sender (tests stub it). */
  resolve?: Resolver;
  /** Timeouts of the default sender. */
  timeouts?: { connectMs?: number; totalMs?: number };
  /** Clock for the `webhook-timestamp` header and the auto-disable rule. */
  now?: () => Date;
  tickMs?: number;
  /** Rows per cleanup statement (tests). */
  cleanupBatch?: number;
}

export interface WebhookWorker {
  /** Claims and sends due deliveries until none are left; resolves with how many were sent. */
  tick(): Promise<number>;
  /** A tick in 500 ms (a listener's row commits with its change). No-op unless started. */
  poke(): void;
  /** Sends exactly this pending delivery now and waits for the result (test send). */
  deliverNow(deliveryId: string): Promise<void>;
  /** Deletes finished deliveries older than 30 days, in batches. */
  cleanup(): Promise<number>;
  start(): void;
  /** Stops the timers and waits for running sends; call before closing the pool. */
  stop(): Promise<void>;
}

interface Claimed {
  id: string;
  endpoint_id: string;
  project_id: string;
  message_id: string;
  event_type: string;
  payload: string;
  attempts: number;
  is_test: boolean;
  url: string;
  secret_enc: string;
  previous_secret_enc: string | null;
}

export function createWebhookWorker(deps: WebhookWorkerDeps): WebhookWorker {
  const { db } = deps;
  const log = deps.logger.child({ component: "webhooks" });
  const now = deps.now ?? (() => new Date());
  const tickMs = deps.tickMs ?? TICK_MS;
  const sender = deps.send
    ? null
    : createSender({
        policy: deps.config.webhooks,
        resolve: deps.resolve,
        connectTimeoutMs: deps.timeouts?.connectMs,
        totalTimeoutMs: deps.timeouts?.totalMs,
      });
  const send: Send = deps.send ?? (sender as NonNullable<typeof sender>).send;
  const userAgent = `Overmark-Webhooks/${deps.config.version} (+https://overmark.io)`;
  const lease = WEBHOOK_LIMITS.leaseSeconds;

  let started = false;
  let timer: NodeJS.Timeout | undefined;
  let cleanupTimer: NodeJS.Timeout | undefined;
  let running: Promise<number> | undefined;
  let again = false;
  const inFlight = new Set<Promise<unknown>>();

  /**
   * One transaction: lock due endpoints (skipping locked ones) and lease them; then, in a fresh
   * snapshot that sees every finish committed before those locks, mark the oldest due delivery
   * of each `sending`. The UPDATE checks the due condition again on the latest row version, so a
   * delivery another worker finished in between is never sent twice. Leases that found nothing
   * are released. With `onlyId`, exactly that delivery (a test send), also on a
   * disabled endpoint.
   */
  async function claim(
    onlyId: string | null,
    skip: readonly string[] = [],
    limit: number = WEBHOOK_LIMITS.batch,
  ): Promise<Claimed[]> {
    const due = sql`((d.status = 'pending' and d.next_attempt_at <= now())
                  or (d.status = 'sending' and d.locked_until < now()))`;
    const only = onlyId === null ? sql`(e.enabled or d.is_test)` : sql`d.id = ${onlyId}`;
    // A paused endpoint (a recent failure) waits, except for a test send.
    const awake =
      onlyId === null ? sql`(e.paused_until is null or e.paused_until <= now())` : sql`true`;
    // When a row became due: its next attempt, or for a stale `sending` row its lease's end.
    const dueAt = sql`case when d.status = 'pending' then d.next_attempt_at else d.locked_until end`;
    const skipped =
      skip.length === 0
        ? sql`true`
        : sql`e.id not in (${sql.join(
            skip.map((id) => sql`${id}`),
            sql`, `,
          )})`;
    return db.transaction(async (tx) => {
      const free = sql`(e.lease_until is null or e.lease_until < now()) and ${skipped} and ${awake}`;
      const leased = await tx.execute<{ id: string } & Record<string, unknown>>(sql`
        with due_ep as (
          -- Starts from the due rows: two partial indexes, one per status (review S2).
          select d.endpoint_id, min(${dueAt}) as at
          from webhook_delivery d join webhook_endpoint e on e.id = d.endpoint_id
          where ${due} and ${only} and ${free}
          group by d.endpoint_id
        ), ep as (
          select e.id from webhook_endpoint e join due_ep on due_ep.endpoint_id = e.id
          where ${free}
          -- Oldest due delivery first, not endpoint id (review S3).
          order by due_ep.at, e.id
          limit ${limit}
          -- Not FOR UPDATE: a comment transaction inserting a delivery holds FOR KEY SHARE on
          -- the endpoint through the foreign key, which must not hide it from the worker.
          for no key update of e skip locked
        )
        update webhook_endpoint e set lease_until = now() + make_interval(secs => ${lease})
        from ep where e.id = ep.id
        returning e.id`);
      if (leased.length === 0) return [];
      const ids = sql.join(
        leased.map((r) => sql`${r.id}`),
        sql`, `,
      );
      const rows = await tx.execute<Claimed & Record<string, unknown>>(sql`
        with head as (
          select distinct on (d.endpoint_id) d.id, e.url, e.secret_enc,
            case when e.previous_secret_expires_at > now() then e.previous_secret_enc end
              as previous_secret_enc
          from webhook_delivery d
          join webhook_endpoint e on e.id = d.endpoint_id
          where d.endpoint_id in (${ids}) and ${due} and ${only}
          order by d.endpoint_id, d.created_at, d.id
        )
        update webhook_delivery d
        set status = 'sending', attempts = d.attempts + 1, last_attempt_at = now(),
            locked_until = now() + make_interval(secs => ${lease})
        from head where d.id = head.id and ${due}
        returning d.id, d.endpoint_id, d.project_id, d.message_id, d.event_type, d.payload,
                  d.attempts, d.is_test, head.url, head.secret_enc, head.previous_secret_enc`);
      const claimed = new Set(rows.map((r) => r.endpoint_id));
      const idle = leased.filter((r) => !claimed.has(r.id));
      if (idle.length > 0) {
        await tx.execute(sql`
          update webhook_endpoint set lease_until = null
          where id in (${sql.join(
            idle.map((r) => sql`${r.id}`),
            sql`, `,
          )})`);
      }
      return [...rows];
    });
  }

  /** The delivery is still ours: same id, still `sending`, same attempt. */
  const ours = (row: Claimed) =>
    sql`id = ${row.id} and status = 'sending' and attempts = ${row.attempts}`;

  async function disable(tx: Tx, endpointId: string, reason: "failing" | "gone"): Promise<void> {
    const [ep] = await tx.execute<
      { project_id: string; organization_id: string; url: string; events: string[] } & Record<
        string,
        unknown
      >
    >(sql`
      update webhook_endpoint e
      set enabled = false, disabled_reason = ${reason}, disabled_at = now(), lease_until = null,
          updated_at = now()
      from project p
      where e.id = ${endpointId} and e.enabled and p.id = e.project_id
      returning e.project_id, p.organization_id, e.url, e.events`);
    if (!ep) return;
    await tx.execute(sql`
      update webhook_delivery
      set status = 'failed', last_error = 'endpoint disabled', locked_until = null
      where endpoint_id = ${endpointId} and status = 'pending'`);
    await record(tx, SYSTEM_CALLER, {
      action: "webhook.disable",
      organizationId: ep.organization_id,
      projectId: ep.project_id,
      targetType: "webhook",
      targetId: endpointId,
      meta: { webhookId: endpointId, host: hostOf(ep.url), events: ep.events, reason },
    });
    log.warn({ endpointId, reason }, "webhook endpoint disabled");
  }

  async function finish(row: Claimed, result: SendResult): Promise<void> {
    await db.transaction(async (tx) => {
      const fields = sql`response_status = ${result.status}, response_ms = ${result.ms},
        response_excerpt = ${result.excerpt}`;
      const response = sql`${fields}, last_error = ${result.error?.slice(0, 500) ?? null}`;
      if (row.is_test) {
        // A test send is one attempt and says nothing about the endpoint's health.
        await tx.execute(sql`
          update webhook_delivery
          set status = ${result.ok ? "delivered" : "failed"},
              delivered_at = ${result.ok ? sql`now()` : null}, locked_until = null, ${response}
          where ${ours(row)}`);
        await tx.execute(
          sql`update webhook_endpoint set lease_until = null where id = ${row.endpoint_id}`,
        );
        return;
      }
      if (result.ok) {
        const done = await tx.execute(sql`
          update webhook_delivery
          set status = 'delivered', delivered_at = now(), locked_until = null, ${response}
          where ${ours(row)} returning id`);
        if (done.length === 0) return;
        await tx.execute(sql`
          update webhook_endpoint
          set consecutive_failures = 0, failing_since = null, last_success_at = now(),
              lease_until = null, paused_until = null
          where id = ${row.endpoint_id}`);
        return;
      }
      // Locks the endpoint row first, so a hand-made disable that is committing is seen: a
      // failed attempt on an endpoint turned off meanwhile is final (review N2), else it would
      // stay pending and go out when the endpoint is turned back on.
      const [state] = await tx.execute<{ enabled: boolean } & Record<string, unknown>>(sql`
        select enabled from webhook_endpoint where id = ${row.endpoint_id} for no key update`);
      const gone = result.status === 410;
      const off = state?.enabled !== true;
      const final = gone || off || isFinalAttempt(row.attempts);
      const wait = retryDelaySeconds(row.attempts, result.status, result.retryAfter);
      const lastError = off && !gone ? "endpoint disabled" : (result.error?.slice(0, 500) ?? null);
      const done = await tx.execute(sql`
        update webhook_delivery
        set status = ${final ? "failed" : "pending"}, locked_until = null, ${fields},
            last_error = ${lastError},
            next_attempt_at = ${final ? sql`next_attempt_at` : sql`now() + make_interval(secs => ${wait})`}
        where ${ours(row)} returning id`);
      if (done.length === 0) return;
      if (off) {
        await tx.execute(
          sql`update webhook_endpoint set lease_until = null where id = ${row.endpoint_id}`,
        );
        return;
      }
      const pause = Math.min(wait, WEBHOOK_LIMITS.pauseMaxSeconds);
      const [ep] = await tx.execute<
        { consecutive_failures: number; failing_since: Date | string | null } & Record<
          string,
          unknown
        >
      >(sql`
        update webhook_endpoint
        set consecutive_failures = consecutive_failures + 1,
            failing_since = coalesce(failing_since, now()), lease_until = null,
            paused_until = now() + make_interval(secs => ${pause})
        where id = ${row.endpoint_id}
        returning consecutive_failures, failing_since`);
      if (gone) {
        await disable(tx, row.endpoint_id, "gone");
      } else if (ep) {
        const since = ep.failing_since === null ? null : new Date(ep.failing_since);
        if (shouldAutoDisable(since, ep.consecutive_failures, now())) {
          await disable(tx, row.endpoint_id, "failing");
        }
      }
    });
  }

  /** Sends one claimed delivery and records the outcome; true on a 2xx. */
  async function deliver(row: Claimed): Promise<boolean> {
    let result: SendResult;
    if (row.attempts > WEBHOOK_LIMITS.maxAttempts) {
      // A worker stopped during the final attempt and its lease ran out: give up.
      result = {
        ok: false,
        status: null,
        ms: 0,
        excerpt: null,
        error: "gave up: the final attempt did not finish",
        retryAfter: null,
      };
    } else {
      let secrets: string[];
      try {
        secrets = [decryptSecret(deps.config.authSecret, row.endpoint_id, row.secret_enc)];
        if (row.previous_secret_enc) {
          try {
            secrets.push(
              decryptSecret(deps.config.authSecret, row.endpoint_id, row.previous_secret_enc),
            );
          } catch {
            // The current secret still signs; an unreadable previous one is just left out.
          }
        }
      } catch (error) {
        if (!(error instanceof SecretUnreadableError)) throw error;
        secrets = [];
      }
      if (secrets.length === 0) {
        result = {
          ok: false,
          status: null,
          ms: 0,
          excerpt: null,
          error: "secret unreadable",
          retryAfter: null,
        };
      } else {
        const timestamp = Math.floor(now().getTime() / 1000);
        result = await send({
          url: row.url,
          body: row.payload,
          headers: {
            "content-type": "application/json",
            "user-agent": userAgent,
            "webhook-id": row.message_id,
            "webhook-timestamp": String(timestamp),
            "webhook-signature": signatureHeader(secrets, row.message_id, timestamp, row.payload),
            "overmark-event": row.event_type,
          },
        }).catch((error: unknown) => ({
          ok: false,
          status: null,
          ms: 0,
          excerpt: null,
          error: String((error as Error)?.message ?? error).slice(0, 500),
          retryAfter: null,
        }));
      }
    }
    await finish(row, result);
    log.info(
      {
        deliveryId: row.id,
        endpointId: row.endpoint_id,
        event: row.event_type,
        attempt: row.attempts,
        status: result.status,
        ms: result.ms,
        outcome: result.ok ? "delivered" : (result.error ?? "failed"),
      },
      "webhook attempt",
    );
    return result.ok;
  }

  function track<T>(p: Promise<T>): Promise<T> {
    inFlight.add(p);
    void p.finally(() => inFlight.delete(p)).catch(() => {});
    return p;
  }

  /**
   * Claims and sends until nothing is due, in `batch` lanes of one endpoint at a time: a lane
   * whose receiver is slow holds up only itself (review S3). An endpoint whose attempt failed is
   * paused in the database and also left alone for the rest of the tick.
   */
  async function runTick(): Promise<number> {
    let total = 0;
    const failed = new Set<string>();
    const lane = async () => {
      for (;;) {
        const [row] = await claim(null, [...failed], 1);
        if (!row) return;
        total += 1;
        try {
          if (!(await track(deliver(row)))) failed.add(row.endpoint_id);
        } catch (error) {
          failed.add(row.endpoint_id);
          log.error({ deliveryId: row.id, err: safeError(error) }, "webhook delivery failed");
        }
      }
    };
    await Promise.all(Array.from({ length: WEBHOOK_LIMITS.batch }, lane));
    return total;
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
        .catch((error: unknown) => log.error({ err: safeError(error) }, "webhook tick failed"))
        .finally(() => schedule(tickMs));
    }, ms);
    timer.unref();
  }

  async function deliverNow(deliveryId: string): Promise<void> {
    // The endpoint may have a request in flight; wait for its lease (at most ~11 s overall).
    const deadline = Date.now() + WEBHOOK_LIMITS.totalTimeoutMs;
    for (;;) {
      const [row] = await claim(deliveryId);
      if (row) {
        await track(deliver(row));
        return;
      }
      const [state] = await db.execute<{ status: string } & Record<string, unknown>>(
        sql`select status from webhook_delivery where id = ${deliveryId}`,
      );
      if (!state || (state.status !== "pending" && state.status !== "sending")) return;
      if (Date.now() > deadline) return;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }

  /** In batches without `RETURNING` (review N8): a busy month is many short statements. */
  async function cleanup(): Promise<number> {
    const batch = deps.cleanupBatch ?? WEBHOOK_LIMITS.cleanupBatch;
    let deleted = 0;
    for (;;) {
      const result = (await db.execute(sql`
        delete from webhook_delivery where id in (
          select id from webhook_delivery
          where status in ('delivered', 'failed')
            and created_at < now() - make_interval(days => ${WEBHOOK_LIMITS.retentionDays})
          limit ${batch})`)) as unknown as { count: number };
      deleted += result.count;
      if (result.count < batch) break;
    }
    if (deleted > 0) log.info({ deleted }, "old webhook deliveries deleted");
    return deleted;
  }

  return {
    tick,
    poke() {
      if (!started) return;
      if (running) {
        again = true;
        return;
      }
      clearTimeout(timer);
      schedule(POKE_MS);
    },
    deliverNow,
    cleanup,
    start() {
      if (started) return;
      started = true;
      schedule(0);
      cleanupTimer = setInterval(() => {
        void cleanup().catch((error: unknown) =>
          log.error({ err: safeError(error) }, "webhook cleanup failed"),
        );
      }, CLEANUP_MS);
      cleanupTimer.unref();
    },
    async stop() {
      started = false;
      clearTimeout(timer);
      clearInterval(cleanupTimer);
      await running?.catch(() => {});
      await Promise.allSettled([...inFlight]);
      sender?.close();
    },
  };
}

/** The host of an endpoint URL, for audit rows and logs (never the path: it may hold a token). */
export function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return "";
  }
}
