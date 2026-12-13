import { AsyncLocalStorage } from "node:async_hooks";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "./schema";

/**
 * Server-side limits on every pool connection: a backstop so that a stuck lock or a transaction
 * left open can never hold the pool forever (review N1). Migrations run on their own connection
 * (`migrate`) and are not affected; the outbox worker's statements are short and send mail
 * outside any transaction.
 */
export const POOL_TIMEOUTS = {
  /** Longest single statement. */
  statementTimeoutMs: 30_000,
  /** Longest wait for a row or table lock; a waiter gets an error instead of hanging. */
  lockTimeoutMs: 10_000,
  /** A transaction idle this long (waiting on the application) is ended by the server. */
  idleInTransactionTimeoutMs: 15_000,
} as const;

export interface CreateDbOptions {
  /** Pool size. */
  max?: number;
  /** Seconds to wait for a TCP connection before failing a query. */
  connectTimeout?: number;
  /** Override the server-side timeouts (tests use shorter ones). */
  timeouts?: Partial<Record<keyof typeof POOL_TIMEOUTS, number>>;
  /**
   * Throw when a query goes through the pool while a `db.transaction` callback is still open
   * in the same async context (review N1). Such a query needs a second connection while the
   * first is held, which exhausts the pool under load. On in tests, off in production.
   */
  guardTransactions?: boolean;
}

/** Thrown by the transaction guard; a programming error, never a user error. */
export class PoolUseInTransactionError extends Error {
  constructor(query: string) {
    super(
      `a query used the connection pool while a transaction was open; pass the transaction handle instead: ${query.slice(0, 120)}`,
    );
    this.name = "PoolUseInTransactionError";
  }
}

export function createDb(url: string, options: CreateDbOptions = {}) {
  const t = { ...POOL_TIMEOUTS, ...options.timeouts };
  const client = postgres(url, {
    max: options.max ?? 10,
    connect_timeout: options.connectTimeout ?? 10,
    onnotice: () => {},
    connection: {
      statement_timeout: t.statementTimeoutMs,
      lock_timeout: t.lockTimeoutMs,
      idle_in_transaction_session_timeout: t.idleInTransactionTimeoutMs,
    },
  });
  const db = drizzle(client, { schema });
  if (options.guardTransactions) guardTransactions(db, client);
  return db;
}

/**
 * Marks the async context of every `db.transaction` callback as "inside a transaction" until it
 * settles, and makes the pool's query entry point refuse to run there. Work that a transaction
 * starts and leaves running after it ends is not affected (the mark is switched off at the end).
 */
function guardTransactions(db: ReturnType<typeof drizzle>, client: postgres.Sql): void {
  const open = new AsyncLocalStorage<{ open: boolean }>();
  const unsafe = client.unsafe.bind(client);
  client.unsafe = ((query: string, ...rest: unknown[]) => {
    if (open.getStore()?.open) throw new PoolUseInTransactionError(query);
    return (unsafe as (...args: unknown[]) => unknown)(query, ...rest);
  }) as typeof client.unsafe;
  const transaction = db.transaction.bind(db);
  db.transaction = ((callback: Parameters<typeof transaction>[0], config?: unknown) => {
    // A second `db.transaction` from inside one would lease a second connection the same way.
    if (open.getStore()?.open) throw new PoolUseInTransactionError("begin (nested db.transaction)");
    const mark = { open: true };
    return open.run(mark, () =>
      (transaction as (cb: typeof callback, c?: unknown) => Promise<unknown>)(async (tx) => {
        try {
          return await callback(tx);
        } finally {
          mark.open = false;
        }
      }, config),
    );
  }) as typeof db.transaction;
}

export type Db = ReturnType<typeof createDb>;
/** The handle a `db.transaction` callback receives. */
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
/** Either the pool or a transaction: what services take when they may join the caller's. */
export type DbOrTx = Db | Tx;

export async function closeDb(db: Db, timeoutSeconds = 5): Promise<void> {
  await db.$client.end({ timeout: timeoutSeconds });
}

export { newId } from "./ids";
export {
  getMigrationStatus,
  type MigrateResult,
  type MigrationEntry,
  type MigrationStatus,
  migrate,
  migrationFailureHint,
  readMigrationJournal,
} from "./migrate";
export { schema };
