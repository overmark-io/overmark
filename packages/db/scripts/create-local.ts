// Creates the role and database named in DATABASE_URL on a local Postgres, if they are missing.
// Safe to run again. For local development only: the role also gets CREATEDB so the
// integration tests can create and drop their throwaway databases.
//
//   pnpm db:create
//
// Connects as a superuser through DATABASE_ADMIN_URL, by default your OS user on the same host
// and port as DATABASE_URL (how Postgres.app and Homebrew Postgres are set up out of the box).
import { userInfo } from "node:os";
import postgres from "postgres";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  console.error("DATABASE_URL is not set. Copy .env.example to .env first.");
  process.exit(1);
}

const target = new URL(databaseUrl);
const role = decodeURIComponent(target.username);
const password = decodeURIComponent(target.password);
const database = decodeURIComponent(target.pathname.slice(1));
if (!role || !database) {
  console.error(
    "DATABASE_URL must name a user and a database, e.g. postgres://overmark:overmark@localhost:5432/overmark",
  );
  process.exit(1);
}

const adminUrl =
  process.env.DATABASE_ADMIN_URL ??
  `postgres://${encodeURIComponent(userInfo().username)}@${target.host}/postgres`;
const where = new URL(adminUrl).host;

const ident = (name: string) => `"${name.replaceAll('"', '""')}"`;
const literal = (value: string) => `'${value.replaceAll("'", "''")}'`;

const sql = postgres(adminUrl, { max: 1, connect_timeout: 5, onnotice: () => {} });
try {
  const roles = await sql`select 1 from pg_roles where rolname = ${role}`;
  if (roles.length === 0) {
    // Identifiers and passwords can't be bound as parameters in CREATE ROLE.
    await sql.unsafe(`create role ${ident(role)} login createdb password ${literal(password)}`);
    console.log(`Created role ${role} on ${where}.`);
  } else {
    console.log(`Role ${role} already exists on ${where}.`);
  }

  const dbs = await sql`select 1 from pg_database where datname = ${database}`;
  if (dbs.length === 0) {
    await sql.unsafe(`create database ${ident(database)} owner ${ident(role)}`);
    console.log(`Created database ${database} owned by ${role}.`);
  } else {
    console.log(`Database ${database} already exists.`);
  }
  console.log("Done. Start the app with: pnpm dev");
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`Could not set up the database on ${where}: ${message}`);
  console.error(
    "Is Postgres running? If your superuser isn't your OS user, set DATABASE_ADMIN_URL, e.g. postgres://postgres:secret@localhost:5432/postgres",
  );
  process.exitCode = 1;
} finally {
  await sql.end({ timeout: 5 });
}
