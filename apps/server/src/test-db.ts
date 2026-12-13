import { randomBytes } from "node:crypto";
import postgres from "postgres";

/**
 * Integration tests create a throwaway database on this server and drop it afterwards.
 * Default matches .env.example and `pnpm db:create` (local Postgres on 5432; the role needs
 * CREATEDB, which db:create grants); override with TEST_DATABASE_URL.
 */
export const TEST_ADMIN_URL =
  process.env.TEST_DATABASE_URL ?? "postgres://overmark:overmark@localhost:5432/overmark";

/**
 * Whether the database suites can run. Without `TEST_DATABASE_URL` an unreachable default
 * server skips them (a laptop without Postgres). With it set, the person asked for those
 * tests, so an unreachable server is an error that fails the run instead of a green skip.
 */
export async function databaseReachable(): Promise<boolean> {
  const sql = postgres(TEST_ADMIN_URL, { max: 1, connect_timeout: 2, onnotice: () => {} });
  try {
    await sql`select 1`;
    return true;
  } catch (error) {
    if (process.env.TEST_DATABASE_URL) {
      throw new Error(
        `TEST_DATABASE_URL is set but ${new URL(TEST_ADMIN_URL).host} is not reachable: ${
          (error as Error).message || (error as { code?: string }).code
        }`,
      );
    }
    return false;
  } finally {
    await sql.end({ timeout: 1 });
  }
}

export async function createTestDatabase(): Promise<{ url: string; drop: () => Promise<void> }> {
  const name = `overmark_test_${randomBytes(4).toString("hex")}`;
  const admin = postgres(TEST_ADMIN_URL, { max: 1, onnotice: () => {} });
  await admin.unsafe(`create database "${name}"`);
  const url = new URL(TEST_ADMIN_URL);
  url.pathname = `/${name}`;
  return {
    url: url.toString(),
    drop: async () => {
      // WITH (FORCE) cannot terminate an autovacuum worker unless the role is a superuser (or
      // holds pg_signal_autovacuum_worker); one may be on the database for a moment, so retry.
      for (let attempt = 1; ; attempt++) {
        try {
          await admin.unsafe(`drop database if exists "${name}" with (force)`);
          break;
        } catch (error) {
          if ((error as { code?: string }).code !== "42501" || attempt >= 20) throw error;
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
      }
      await admin.end({ timeout: 5 });
    },
  };
}
