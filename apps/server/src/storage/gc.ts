import type { Db } from "@overmark/db";
import { sql } from "drizzle-orm";
import type { Logger } from "../logger";
import { safeError } from "../safe-error";
import type { LocalStorage } from "./local";
import type { Storage } from "./types";
import { StorageError } from "./types";

// The storage GC worker (screenshots design §8.1). Rows are tombstoned by the trigger of
// migration 0011 inside every deleting transaction; this worker deletes the files after commit.
// Woken by NOTIFY (delivered only on commit), every 10 minutes and once at boot. Every
// statement autocommits; nothing holds a transaction across network I/O. Claims use
// FOR UPDATE SKIP LOCKED plus a lease (`next_attempt_at`), so several instances can run it.

export const GC_CHANNEL = "overmark_storage_gc";
export const SWEEP_MS = 10 * 60_000;
export const BATCH = 100;
export const MAX_BATCHES = 10;
export const EXPIRED_PER_RUN = 500;
export const CONCURRENCY = 4;
/** Lease of a claimed key: no other worker takes it within this time. */
const LEASE = "10 minutes";
/** Logged once at error after this many failed attempts; it keeps retrying every 6 h. */
export const LOUD_AFTER = 20;

export interface GcDeps {
  db: Db;
  storage: Storage;
  logger: Logger;
  /** Sweep period; default 10 minutes. */
  sweepMs?: number;
  /** Debounce after a NOTIFY; default 200 ms. */
  debounceMs?: number;
  /** Listen for NOTIFY (default true; off in tests that drive `run()` by hand). */
  listen?: boolean;
}

export interface RunResult {
  expired: number;
  deleted: number;
  failed: number;
  tmp: number;
}

export interface StorageGc {
  /** One run (§8.1 steps 1–7); concurrent calls share the running one. */
  run(): Promise<RunResult>;
  /** Resolves once no run is in progress or scheduled. */
  idle(): Promise<void>;
  /** Number of runs completed (tests). */
  runs(): number;
  stop(): Promise<void>;
}

function reason(error: unknown): string {
  const message = error instanceof StorageError ? error.message : safeError(error).message;
  return message.slice(0, 300);
}

async function pool<T>(items: T[], n: number, work: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (next < items.length) {
        const item = items[next++] as T;
        await work(item);
      }
    }),
  );
}

export function startStorageGc(deps: GcDeps): StorageGc {
  const { db, storage, logger } = deps;
  const client = db.$client;
  const debounceMs = deps.debounceMs ?? 200;
  let running: Promise<RunResult> | null = null;
  let again = false;
  let scheduled: NodeJS.Timeout | undefined;
  let stopped = false;
  let completed = 0;
  const loud = new Set<string>();

  async function once(): Promise<RunResult> {
    const result: RunResult = { expired: 0, deleted: 0, failed: 0, tmp: 0 };
    // 1. Unclaimed uploads past their hour; the trigger tombstones their keys.
    // The predicate is repeated outside: Postgres rechecks it on the row a concurrent claim
    // just updated, so an upload claimed while this waited on its lock stays (review R6).
    const expired = await client`
      delete from attachment
      where comment_id is null and expires_at < now() and id in (
        select id from attachment
        where comment_id is null and expires_at < now()
        order by expires_at limit ${EXPIRED_PER_RUN}
      ) returning id`;
    result.expired = expired.length;
    if (storage.driver === "off") return result;
    for (let batch = 0; batch < MAX_BATCHES && !stopped; batch++) {
      // 2. Claim due keys with a lease.
      const claimed = await client<{ storage_key: string; attempts: number }[]>`
        update storage_deletion
        set attempts = attempts + 1, next_attempt_at = now() + ${LEASE}::interval
        where storage_key in (
          select storage_key from storage_deletion
          where next_attempt_at <= now()
          order by next_attempt_at limit ${BATCH}
          for update skip locked
        )
        returning storage_key, attempts`;
      if (claimed.length === 0) break;
      const done: string[] = [];
      const failed: { key: string; attempts: number; error: string }[] = [];
      // 3. Delete the files, four at a time.
      await pool(claimed, CONCURRENCY, async ({ storage_key: key, attempts }) => {
        try {
          await storage.delete(key);
          done.push(key);
        } catch (error) {
          failed.push({ key, attempts, error: reason(error) });
        }
      });
      // 4. Done keys go; failed ones back off (2^attempts minutes, at most 6 hours). The exponent
      // is capped: 2^38 minutes is out of interval range (review R7).
      if (done.length > 0) {
        await client`delete from storage_deletion where storage_key = any(${done})`;
      }
      for (const f of failed) {
        await client`
          update storage_deletion
          set next_attempt_at = now() + least(power(2, least(${f.attempts}, 20)) * interval '1 minute', interval '6 hours'),
              last_error = ${f.error}
          where storage_key = ${f.key}`;
        // 7. Loud once per key per process.
        if (f.attempts >= LOUD_AFTER && !loud.has(f.key)) {
          loud.add(f.key);
          logger.error(
            { attempts: f.attempts },
            `could not delete screenshot file after ${LOUD_AFTER} attempts: ${f.error}`,
          );
        }
      }
      result.deleted += done.length;
      result.failed += failed.length;
      // 5. Repeat while a full batch was claimed.
      if (claimed.length < BATCH) break;
    }
    // 6. Local disk: temp files of crashed writes.
    if (storage.driver === "local" && "sweepTemp" in storage) {
      result.tmp = await (storage as LocalStorage).sweepTemp();
    }
    return result;
  }

  function run(): Promise<RunResult> {
    if (running) {
      again = true;
      return running;
    }
    running = (async () => {
      try {
        let result = await once();
        while (again && !stopped) {
          again = false;
          const next = await once();
          result = {
            expired: result.expired + next.expired,
            deleted: result.deleted + next.deleted,
            failed: result.failed + next.failed,
            tmp: result.tmp + next.tmp,
          };
        }
        return result;
      } finally {
        completed++;
        running = null;
      }
    })();
    return running;
  }

  const runLogged = () => {
    if (stopped) return;
    run().catch((error: unknown) => {
      logger.warn({ err: safeError(error) }, "storage GC run failed; retrying at the next sweep");
    });
  };

  const poke = () => {
    if (stopped || scheduled) return;
    scheduled = setTimeout(() => {
      scheduled = undefined;
      runLogged();
    }, debounceMs);
    scheduled.unref();
  };

  const sweep = setInterval(runLogged, deps.sweepMs ?? SWEEP_MS);
  sweep.unref();
  let listener: { unlisten(): Promise<void> } | null = null;
  const listening =
    deps.listen === false
      ? Promise.resolve()
      : client
          .listen(GC_CHANNEL, poke)
          .then((l) => {
            listener = l;
            if (stopped) return l.unlisten();
          })
          .catch((error: unknown) => {
            logger.warn({ err: safeError(error) }, "storage GC could not LISTEN; sweeping only");
          });
  if (deps.listen !== false) runLogged();

  return {
    run,
    async idle() {
      for (;;) {
        if (running) {
          await running.catch(() => {});
          continue;
        }
        if (scheduled) {
          await new Promise((r) => setTimeout(r, debounceMs));
          continue;
        }
        return;
      }
    },
    runs: () => completed,
    async stop() {
      stopped = true;
      clearInterval(sweep);
      clearTimeout(scheduled);
      scheduled = undefined;
      await listening;
      await (listener as { unlisten(): Promise<void> } | null)?.unlisten().catch(() => {});
      await running?.catch(() => {});
    },
  };
}

/** Pending tombstones (status and tests). */
export async function pendingDeletions(db: Db): Promise<number> {
  const [row] = await db.execute<{ n: number }>(
    sql`select count(*)::int as n from storage_deletion`,
  );
  return row?.n ?? 0;
}
