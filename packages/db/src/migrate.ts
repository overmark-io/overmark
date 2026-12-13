import { readFileSync } from "node:fs";
import { join } from "node:path";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate as drizzleMigrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";

// Arbitrary but fixed: every Overmark instance pointing at the same database takes this lock
// before migrating, so concurrent boots run migrations one after another.
const MIGRATION_LOCK_ID = 0x6f766d6b; // "ovmk"

// Drizzle's defaults; spelled out because the health check queries the same table.
const MIGRATIONS_SCHEMA = "drizzle";
const MIGRATIONS_TABLE = "__drizzle_migrations";

export interface MigrationEntry {
  tag: string;
  /** Drizzle's `when` timestamp; stored as `created_at` in the migrations table. */
  when: number;
}

export interface MigrateResult {
  applied: string[];
}

export type MigrationStatus = "ok" | "pending";

export function readMigrationJournal(migrationsFolder: string): MigrationEntry[] {
  const journalPath = join(migrationsFolder, "meta", "_journal.json");
  const journal = JSON.parse(readFileSync(journalPath, "utf8")) as { entries: MigrationEntry[] };
  return journal.entries.map(({ tag, when }) => ({ tag, when }));
}

type Sql = postgres.Sql;

/** Newest applied migration timestamp, or null when nothing has been applied yet. */
async function latestApplied(sql: Sql): Promise<number | null> {
  try {
    const rows = await sql<{ latest: string | null }[]>`
      select max(created_at) as latest from ${sql(MIGRATIONS_SCHEMA)}.${sql(MIGRATIONS_TABLE)}
    `;
    const latest = rows[0]?.latest;
    return latest == null ? null : Number(latest);
  } catch (error) {
    // 42P01 undefined_table, 3F000 invalid_schema_name: fresh database.
    const code = (error as { code?: string }).code;
    if (code === "42P01" || code === "3F000") return null;
    throw error;
  }
}

function pendingEntries(journal: MigrationEntry[], latest: number | null): MigrationEntry[] {
  return journal.filter((entry) => latest === null || entry.when > latest);
}

/**
 * Applies pending migrations from `migrationsFolder`. Holds a session-level advisory lock on a
 * dedicated single connection for the whole run, so two instances booting at once are safe:
 * the second waits, then finds nothing to apply.
 */
export async function migrate(url: string, migrationsFolder: string): Promise<MigrateResult> {
  const journal = readMigrationJournal(migrationsFolder);
  const sql = postgres(url, { max: 1, onnotice: () => {} });
  try {
    await sql`select pg_advisory_lock(${MIGRATION_LOCK_ID})`;
    try {
      const pending = pendingEntries(journal, await latestApplied(sql));
      if (pending.length > 0) {
        await drizzleMigrate(drizzle(sql), {
          migrationsFolder,
          migrationsSchema: MIGRATIONS_SCHEMA,
          migrationsTable: MIGRATIONS_TABLE,
        });
      }
      return { applied: pending.map((entry) => entry.tag) };
    } finally {
      // If the connection is gone the lock went with it; don't mask the original error.
      await sql`select pg_advisory_unlock(${MIGRATION_LOCK_ID})`.catch(() => {});
    }
  } finally {
    await sql.end({ timeout: 5 });
  }
}

/**
 * What the operator can do about a failed migration, when we know (else null). The error is
 * the one `migrate` threw: Drizzle wraps the database error in `cause`.
 */
export function migrationFailureHint(error: unknown): string | null {
  const pg = ((error as { cause?: unknown })?.cause ?? error) as {
    code?: string;
    constraint_name?: string;
    constraint?: string;
  };
  if (pg?.code === "23514" && (pg.constraint_name ?? pg.constraint) === "member_role_check") {
    return (
      'a row in the "member" table has a role other than owner or admin, which Overmark no longer allows. ' +
      "Find it with: SELECT id, organization_id, user_id, role FROM member WHERE role NOT IN ('owner', 'admin'); " +
      "then make each one an admin (UPDATE member SET role = 'admin' WHERE role NOT IN ('owner', 'admin');) " +
      "or delete it, and start Overmark again"
    );
  }
  return null;
}

/** One round trip; throws if the database can't be reached. */
export async function getMigrationStatus(
  sql: Sql,
  journal: MigrationEntry[],
): Promise<MigrationStatus> {
  return pendingEntries(journal, await latestApplied(sql)).length === 0 ? "ok" : "pending";
}
