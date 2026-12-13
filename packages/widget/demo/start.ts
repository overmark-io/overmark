import { type ChildProcess, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import postgres from "postgres";
import { startHostPages } from "./pages.ts";
import { type DemoState, seed } from "./seed.ts";
import { startWebhookReceiver } from "./webhooks.ts";

// The widget's demo harness (widget design §11.1):
//
//   pnpm build && pnpm --filter @overmark/widget demo [--watch]
//
// Creates a throwaway database on TEST_DATABASE_URL's server, runs the built instance on it,
// seeds people, projects, invites and comments over HTTP, and serves the host pages on two other
// origins (one allowed, one not). Everything is dropped on exit. No Docker.
//
// Ports: DEMO_INSTANCE_PORT (default 3210), DEMO_HOST_PORT (3200), DEMO_FOREIGN_PORT (3201),
// DEMO_WEBHOOK_PORT (3202: a recording webhook receiver, read at <host>/__demo/webhooks.json).
//
// Email is on: the instance writes mail to a temporary folder (OVERMARK_MAIL_CAPTURE_DIR),
// readable at <host>/__demo/mail?to=<email> (dashboard design §11.1). Screenshots are kept in
// another temporary folder (STORAGE_DIR). DEMO_NO_EMAIL=1 runs
// without email; DEMO_EMPTY=1 starts on an empty database without seeding (first-run tests).

const root = resolve(import.meta.dirname, "..", "..", "..");
const serverEntry = join(root, "apps/server/dist/index.js");
const adminUrl =
  process.env.TEST_DATABASE_URL ?? "postgres://overmark:overmark@localhost:5432/overmark";
const instancePort = Number(process.env.DEMO_INSTANCE_PORT ?? 3210);
const hostPort = Number(process.env.DEMO_HOST_PORT ?? 3200);
const foreignPort = Number(process.env.DEMO_FOREIGN_PORT ?? 3201);
const webhookPort = Number(process.env.DEMO_WEBHOOK_PORT ?? 3202);
const instance = `http://localhost:${instancePort}`;
const host = `http://127.0.0.1:${hostPort}`;
const foreignHost = `http://127.0.0.1:${foreignPort}`;
const webhookBase = `http://127.0.0.1:${webhookPort}`;
const watch = process.argv.includes("--watch");
const empty = process.env.DEMO_EMPTY === "1";
const mailDir =
  process.env.DEMO_NO_EMAIL === "1" ? null : mkdtempSync(join(tmpdir(), "overmark-demo-mail-"));
// Screenshot files (screenshots design §11, part A): local storage in a temp folder, dropped on exit.
const storageDir = mkdtempSync(join(tmpdir(), "overmark-demo-storage-"));

if (!existsSync(serverEntry)) {
  console.error(
    "The demo runs the built server. Run `pnpm build` first (apps/server/dist/index.js is missing).",
  );
  process.exit(1);
}

const dbName = `overmark_demo_${randomBytes(4).toString("hex")}`;
const admin = postgres(adminUrl, { max: 1, onnotice: () => {} });
let server: ChildProcess | undefined;
const pages: Server[] = [];
let state: DemoState | null = null;
let cleaning: Promise<void> | null = null;
let demoDb: ReturnType<typeof postgres> | null = null;
let ready = false;

function cleanup(code: number): Promise<void> {
  cleaning ??= (async () => {
    for (const p of pages) p.close();
    if (server && server.exitCode === null) {
      const exited = new Promise((r) => server?.once("exit", r));
      server.kill("SIGTERM");
      await Promise.race([exited, new Promise((r) => setTimeout(r, 5000))]);
      if (server.exitCode === null) server.kill("SIGKILL");
    }
    try {
      await admin.unsafe(`drop database if exists "${dbName}" with (force)`);
    } catch (error) {
      console.error(`Could not drop ${dbName}:`, (error as Error).message);
    }
    await admin.end({ timeout: 2 }).catch(() => {});
    await demoDb?.end({ timeout: 2 }).catch(() => {});
    if (mailDir) rmSync(mailDir, { recursive: true, force: true });
    rmSync(storageDir, { recursive: true, force: true });
    process.exit(code);
  })();
  return cleaning;
}

process.on("SIGINT", () => void cleanup(0));
process.on("SIGTERM", () => void cleanup(0));
process.on("uncaughtException", (error) => {
  console.error(error);
  void cleanup(1);
});
process.on("unhandledRejection", (error) => {
  console.error(error);
  void cleanup(1);
});

async function waitForHealth(url: string, ms: number) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${url}/api/health`);
      if (res.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`the instance did not become healthy at ${url}`);
}

// Databases of earlier runs that could not drop their own (killed with SIGKILL, power cut):
// only this harness's name pattern, and only when nobody is connected to them.
const stale = await admin<{ datname: string }[]>`
  select datname from pg_database d
  where datname ~ '^overmark_demo_[0-9a-f]{8}$'
    and not exists (select 1 from pg_stat_activity a where a.datname = d.datname)`;
for (const { datname } of stale) {
  await admin.unsafe(`drop database if exists "${datname}"`).catch(() => {});
}
if (stale.length) console.log(`Dropped ${stale.length} stale demo database(s).`);

await admin.unsafe(`create database "${dbName}"`);
const dbUrl = new URL(adminUrl);
dbUrl.pathname = `/${dbName}`;

server = spawn(process.execPath, [serverEntry], {
  cwd: root,
  stdio: ["ignore", "pipe", "pipe"],
  env: {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    DATABASE_URL: dbUrl.toString(),
    AUTH_SECRET: randomBytes(36).toString("base64url"),
    PUBLIC_URL: instance,
    PORT: String(instancePort),
    NODE_ENV: "development",
    LOG_LEVEL: process.env.DEMO_LOG_LEVEL ?? "warn",
    OVERMARK_RATE_LIMIT_SCALE: "1000",
    ...(mailDir ? { OVERMARK_MAIL_CAPTURE_DIR: mailDir } : {}),
    // Notification digests go out two seconds after the first update (notifications design §10.3).
    NOTIFY_DIGEST_SECONDS: process.env.NOTIFY_DIGEST_SECONDS ?? "2",
    STORAGE_DRIVER: "local",
    STORAGE_DIR: storageDir,
    // The demo talks to it directly, not through a proxy.
    TRUSTED_PROXY_HOPS: "1",
    // The recording receiver is on loopback, which webhooks refuse unless allowed here.
    WEBHOOK_ALLOWED_HOSTS: "127.0.0.1/32",
  },
});
server.stdout?.on("data", (d) => process.stdout.write(`[instance] ${d}`));
server.stderr?.on("data", (d) => process.stderr.write(`[instance] ${d}`));
server.once("exit", (code) => {
  if (!cleaning) {
    console.error(`The instance exited (${code}).`);
    void cleanup(1);
  }
});

const receiver = await startWebhookReceiver(webhookPort);
pages.push(receiver.server);

for (const [port] of [[hostPort], [foreignPort]] as const) {
  pages.push(
    await startHostPages({
      port,
      hostname: "127.0.0.1",
      instance,
      state: () => state,
      mailDir,
      ready: () => ready,
      webhooks: receiver,
    }),
  );
}

await waitForHealth(instance, 30_000);
if (!empty) {
  demoDb = postgres(dbUrl.toString(), { max: 1, onnotice: () => {} });
  const db = demoDb;
  state = await seed(instance, host, foreignHost, {
    mailDir,
    webhookBase,
    sql: (statement, params = []) => db.unsafe(statement, params as never[]),
  });
}
ready = true;

if (watch) {
  const { buildWidget, describeBuild } = await import("../build.ts");
  await buildWidget({
    outDir: join(root, "apps/server/dist/public/widget"),
    watch: true,
    onBuild: (r) => console.log(`[widget] ${describeBuild(r)}`),
  });
}

if (!state) {
  console.log(`
Overmark demo is running on an empty database (DEMO_EMPTY=1).

  Dashboard      ${instance}/  (set it up: the first account becomes the instance admin)
  Mail           ${host}/__demo/mail?to=<email>${mailDir ? "" : "  (email off)"}
  Database       ${dbName} (dropped on exit)

Press Ctrl+C to stop.
`);
} else
  console.log(`
Overmark widget demo is running.

  Host pages     ${host}/            (allowed origin)
  Foreign host   ${foreignHost}/plain   (not an allowed origin)
  Instance       ${instance}
  Dashboard      ${instance}/
  State          ${host}/__demo/state.json
  Mail           ${mailDir ? `${host}/__demo/mail?to=<email>` : "off (DEMO_NO_EMAIL=1)"}
  Webhooks       ${webhookBase}/hook (200), /fail (500), /gone (410); received at ${host}/__demo/webhooks.json

  Accounts       ${Object.values(state.people).join(", ")}
  Password       ${state.password}
  Guest invite   ${host}/plain#overmark-invite=${state.invites.reporter}

  Database       ${dbName} (dropped on exit)${watch ? "\n  Watching      packages/widget/src → the instance's widget files" : ""}

Press Ctrl+C to stop.
`);
