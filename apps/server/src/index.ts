import type { ServerType } from "@hono/node-server";
import {
  closeDb,
  createDb,
  migrate,
  migrationFailureHint,
  readMigrationJournal,
} from "@overmark/db";
import { createApp } from "./app";
import { createAuth } from "./auth/auth";
import { startBilling } from "./billing/jobs";
import { termsUrl } from "./billing/notices";
import { createPolar } from "./billing/polar";
import { loadConfig } from "./config";
import { DEFAULT_RATE_LIMITS, scaleRateLimits } from "./http/rate-limit";
import { startServer } from "./http/server";
import { createLogger } from "./logger";
import { createMailer, isOutboxMailer } from "./mail/mailer";
import { resolvePaths } from "./paths";
import { safeError } from "./safe-error";
import {
  claimAdmin,
  getAdminId,
  noAdminWarning,
  unverifiedAdminWarning,
} from "./services/instance";
import { createStorage, startStorageMonitor, volumeWarning } from "./storage";
import { type StorageGc, startStorageGc } from "./storage/gc";
import { createWebhookWorker } from "./webhooks/worker";

// Under Docker Compose Postgres may still be starting when we boot; keep trying for ~30s.
const DB_WAIT_MS = 30_000;

const config = loadConfig();
const logger = createLogger(config.logLevel);
const paths = resolvePaths();
const db = createDb(config.databaseUrl, { connectTimeout: 5 });
let server: ServerType | undefined;
let stopBilling: (() => Promise<void>) | undefined;
let stopMailer: (() => Promise<void>) | undefined;
let stopStorage: (() => Promise<void>) | undefined;
let stopWebhooks: (() => Promise<void>) | undefined;

/** Host, port and database only, so the URL can be logged without the password. */
function describeDbUrl(url: string): string {
  const u = new URL(url);
  return `${u.hostname}:${u.port || 5432}${u.pathname}`;
}

/** postgres.js connection errors are often AggregateErrors with an empty message. */
function describeError(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const code = (error as { code?: string }).code;
  return [code, error.message].filter(Boolean).join(": ") || error.name;
}

let shuttingDown = false;
async function shutdown(signal: NodeJS.Signals) {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal }, "shutting down");
  // Force-exit if open keep-alive connections or the pool refuse to close in time.
  setTimeout(() => {
    logger.warn("shutdown timed out, exiting");
    process.exit(0);
  }, 10_000).unref();
  const running = server;
  if (running) {
    await new Promise<void>((resolve) => {
      running.close(() => resolve());
      if ("closeIdleConnections" in running) running.closeIdleConnections();
    });
  }
  // The worker may be mid-send; let it finish its batch before the pool goes away.
  await stopBilling?.();
  await stopMailer?.().catch((error) => logger.warn({ err: error }, "error stopping the mailer"));
  await stopWebhooks?.().catch((error) =>
    logger.warn({ err: error }, "error stopping the webhook worker"),
  );
  await stopStorage?.().catch((error) =>
    logger.warn({ err: error }, "error stopping the storage GC"),
  );
  await closeDb(db).catch((error) => logger.warn({ err: error }, "error closing database pool"));
  logger.info("stopped");
  process.exit(0);
}

// Registered before the database wait so `docker stop` during boot exits cleanly too.
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);

async function waitForDatabase(): Promise<void> {
  const deadline = Date.now() + DB_WAIT_MS;
  let delay = 500;
  for (let attempt = 1; ; attempt++) {
    try {
      await db.$client`select 1`;
      return;
    } catch (error) {
      const err = describeError(error);
      if (Date.now() + delay > deadline) {
        logger.fatal(
          { db: describeDbUrl(config.databaseUrl), err },
          `could not reach the database after ${attempt} attempts in ~${DB_WAIT_MS / 1000}s; check DATABASE_URL and that Postgres is running`,
        );
        process.exit(1);
      }
      logger.warn({ attempt, retryInMs: delay, err }, "database not reachable yet, retrying");
      await new Promise((resolve) => setTimeout(resolve, delay));
      delay = Math.min(delay * 2, 4000);
    }
  }
}

logger.info(
  { version: config.version, db: describeDbUrl(config.databaseUrl) },
  "starting overmark",
);
await waitForDatabase();

const journal = readMigrationJournal(paths.migrationsFolder);
try {
  const { applied } = await migrate(config.databaseUrl, paths.migrationsFolder);
  if (applied.length > 0) logger.info({ applied }, `applied ${applied.length} migration(s)`);
  else logger.info({ total: journal.length }, "database schema up to date, no migrations applied");
} catch (error) {
  // Drizzle runs all pending migrations in one transaction, so a failure rolls back cleanly.
  const hint = migrationFailureHint(error);
  logger.fatal(
    { err: safeError(error), ...(hint ? { fix: hint } : {}) },
    hint
      ? `migrations failed; no pending migration was applied. To fix: ${hint}`
      : "migrations failed; no pending migration was applied",
  );
  await closeDb(db).catch(() => {});
  process.exit(1);
}

// Repairs a crash between a first sign-up's commit (or verification) and its claim hook.
try {
  const emailEnabled = config.smtp !== null || config.mailCaptureDir !== null;
  const claimed = await claimAdmin(db, config, { emailEnabled });
  if (claimed) logger.info({ userId: claimed }, "instance admin claimed at boot");
  else if ((await getAdminId(db)) === null) logger.warn(noAdminWarning(config));
  const unverified = await unverifiedAdminWarning(db, { emailEnabled });
  if (unverified) logger.warn(unverified);
} catch (error) {
  logger.fatal({ err: safeError(error) }, "could not check the instance admin");
  await closeDb(db).catch(() => {});
  process.exit(1);
}

// Without SMTP_HOST every email feature is off and nothing is queued.
const mailer = createMailer({ db, config, logger });
if (isOutboxMailer(mailer) && config.smtp) {
  const { host, port, secure, from } = config.smtp;
  logger.info({ host, port, secure, from }, "email on: SMTP outbox worker started");
  mailer.outbox.start();
  stopMailer = () => mailer.outbox.stop();
} else if (isOutboxMailer(mailer) && config.mailCaptureDir) {
  logger.warn(`Mail is captured to ${config.mailCaptureDir}, not sent.`);
  mailer.outbox.start();
  stopMailer = () => mailer.outbox.stop();
} else {
  logger.info("email off (SMTP_HOST not set): invites give a link to copy, no verification");
}
const auth = createAuth({ db, config, mailer, logger });
if (config.rateLimitScale !== 1) {
  logger.warn(
    { scale: config.rateLimitScale },
    "rate limits scaled up (OVERMARK_RATE_LIMIT_SCALE)",
  );
}

// Storage (screenshots design §1.6): a failed check does not stop the server; screenshots are
// off until it works. Invalid configuration already stopped it in loadConfig.
const rawStorage = createStorage(config.storage);
const checked = await rawStorage.check();
if (checked.state === "ok") {
  logger.info({ driver: checked.driver, location: checked.location }, "storage ok");
} else if (checked.state === "off") {
  logger.info("storage off (STORAGE_DRIVER=off): screenshots are off");
} else {
  logger.error(
    { driver: checked.driver, err: checked.error },
    `storage check failed: ${checked.error}; screenshots are off until it works`,
  );
}
const volume = await volumeWarning(config.storage, config.nodeEnv);
if (volume) logger.warn(volume);
const monitor = startStorageMonitor(rawStorage, logger);
const storage = monitor.storage;
let gc: StorageGc | undefined;
try {
  gc = startStorageGc({ db, storage, logger });
} catch (error) {
  logger.warn({ err: safeError(error) }, "storage GC did not start");
}
stopStorage = async () => {
  monitor.stop();
  await gc?.stop();
};

// Webhooks (MCP and webhooks design §3.4): the worker runs always; with no endpoint it only
// polls the due-delivery index.
const webhookWorker = createWebhookWorker({ db, logger, config });
const { names, cidrs } = config.webhooks.allowedHosts;
if (names.length > 0 || cidrs.length > 0) {
  logger.warn(
    { hosts: names, cidrs },
    "WEBHOOK_ALLOWED_HOSTS is set: webhooks may reach these private hosts",
  );
}
webhookWorker.start();
stopWebhooks = () => webhookWorker.stop();

if (!shuttingDown) {
  const polar = config.billing && config.polar ? createPolar(config.polar) : undefined;
  if (polar && config.instanceAdminEmail)
    stopBilling = startBilling(
      db,
      polar,
      mailer,
      config.publicUrl,
      config.instanceAdminEmail,
      logger,
      termsUrl(config),
    );
  const app = createApp({
    polar,
    db,
    auth,
    config,
    mailer,
    journal,
    paths,
    logger,
    version: config.version,
    rateLimits: scaleRateLimits(DEFAULT_RATE_LIMITS, config.rateLimitScale),
    storage,
    webhooks: { worker: webhookWorker },
  });
  server = startServer(app.fetch, config.port, (info) => {
    logger.info({ port: info.port, publicUrl: config.publicUrl }, "overmark listening");
  });
  server.on("error", (error) => {
    logger.fatal({ err: error }, "server error");
    process.exit(1);
  });
}
