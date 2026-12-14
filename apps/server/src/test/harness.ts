import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type CreateDbOptions,
  createDb,
  type Db,
  migrate,
  readMigrationJournal,
  schema,
} from "@overmark/db";
import { pino } from "pino";
import type { AppDeps } from "../app";
import { createApp } from "../app";
import { type Auth, createAuth } from "../auth/auth";
import { SIGNUP_BINDING_COOKIE } from "../auth/signup-binding";
import { type Config, parseEnv } from "../config";
import { createEvents, type Events } from "../events";
import type { Captcha } from "../http/captcha";
import { DEFAULT_RATE_LIMITS, type RateLimits } from "../http/rate-limit";
import type { Logger } from "../logger";
import { createMailer, type OutboxMailer } from "../mail/mailer";
import type { MailTransport } from "../mail/outbox";
import type { Mailer, OutgoingEmail } from "../mail/types";
import { resolvePaths, type ServerPaths } from "../paths";
import type { Plans } from "../plans";
import type { Storage } from "../storage/types";
import { createTestDatabase } from "../test-db";
import { tempLocalStorage } from "./storage";

export const TEST_ORIGIN = "http://localhost:3100";
export const TEST_PASSWORD = "correct horse battery";

/** A mailer that is "on" and keeps every message in memory instead of queueing it. */
export interface RecordingMailer extends Mailer {
  readonly sent: OutgoingEmail[];
  /** The last message to `to` with `template`, or undefined. */
  last(to: string, template: OutgoingEmail["template"]): OutgoingEmail | undefined;
}

export function createRecordingMailer(): RecordingMailer {
  const sent: OutgoingEmail[] = [];
  return {
    enabled: true,
    sent,
    async send(message) {
      sent.push(message);
      return { queued: true };
    },
    last(to, template) {
      return sent.findLast((m) => m.to === to && m.template === template);
    },
  };
}

export function testConfig(overrides: Record<string, string | undefined> = {}): Config {
  const result = parseEnv({
    DATABASE_URL: "postgres://unused@localhost/unused",
    AUTH_SECRET: "test-secret-".padEnd(48, "x"),
    PUBLIC_URL: TEST_ORIGIN,
    NODE_ENV: "test",
    ...overrides,
  });
  if (!result.ok) throw new Error(result.errors.join("\n"));
  return result.config;
}

let assets: { dir: string; paths: ServerPaths } | undefined;
/** Fixture widget and dashboard files, so app tests don't depend on `pnpm build`. */
export function fixturePaths(): ServerPaths {
  if (assets) return assets.paths;
  const dir = mkdtempSync(join(tmpdir(), "overmark-assets-"));
  mkdirSync(join(dir, "widget"));
  mkdirSync(join(dir, "dashboard", "assets"), { recursive: true });
  writeFileSync(join(dir, "widget", "w.js"), "window.Overmark={};");
  writeFileSync(join(dir, "dashboard", "index.html"), "<!doctype html><title>Overmark</title>");
  writeFileSync(join(dir, "dashboard", "assets", "app-abc123.js"), "console.log(1)");
  const paths = {
    migrationsFolder: resolvePaths().migrationsFolder,
    widgetFile: join(dir, "widget", "w.js"),
    dashboardDir: join(dir, "dashboard"),
  };
  assets = { dir, paths };
  process.once("exit", () => rmSync(dir, { recursive: true, force: true }));
  return paths;
}

export interface TestAppOptions {
  browserAssets?: boolean;
  polar?: AppDeps["polar"];
  /** Extra environment for `parseEnv`, e.g. `{ INSTANCE_ADMIN_EMAIL: "a@x.test" }`. */
  env?: Record<string, string | undefined>;
  /** Use a recording mailer (email on). Default: the disabled mailer. */
  email?: boolean;
  /**
   * Use the real outbox mailer with SMTP configured, sending through this transport instead
   * of SMTP. The worker is not started; tests call `mailer.outbox.tick()`.
   */
  transport?: MailTransport;
  /** Store `settings.signup = "open"`, so any address can register after the first. */
  openSignup?: boolean;
  /** Skip migrations (for tests of the migration itself). */
  migrate?: boolean;
  /** Invite endpoint limits. Default: high, since test requests all share one "address". */
  rateLimits?: RateLimits;
  /** Plan limits; default `createPlans(config)`. */
  plans?: Plans;
  /** Comment events; default a fresh `createEvents()` (exposed as `TestApp.events`). */
  events?: Events;
  /** Captcha for public guests; default `noCaptcha`. */
  captcha?: Captcha;
  logger?: Logger;
  /** Pool size (default 20); load tests use a small pool to exceed it. */
  poolMax?: number;
  /**
   * Refuse pool queries from inside an open transaction (default true). Load tests turn it off
   * to watch the real pool instead.
   */
  guardTransactions?: boolean;
  /** Server-side pool timeouts (default `POOL_TIMEOUTS`); short ones to see them fire. */
  dbTimeouts?: CreateDbOptions["timeouts"];
  /**
   * Screenshot storage; default a local storage in a temp folder, checked once (exposed as
   * `TestApp.storage`).
   */
  storage?: Storage;
  /** Webhook worker and DNS (default: an unstarted worker and the system resolver). */
  webhooks?: AppDeps["webhooks"];
}

type BuildOptions = Pick<
  TestAppOptions,
  | "polar"
  | "env"
  | "email"
  | "transport"
  | "logger"
  | "rateLimits"
  | "plans"
  | "events"
  | "captcha"
  | "storage"
  | "webhooks"
>;

export const TEST_RATE_LIMITS: RateLimits = {
  ...DEFAULT_RATE_LIMITS,
  signupIpDay: { max: 100_000, windowMs: 86_400_000 },
  inviteLookup: { max: 100_000, windowMs: 60_000 },
  inviteAccept: { max: 100_000, windowMs: 60_000 },
  inviteCreate: { max: 100_000, windowMs: 60_000 },
  commentWrite: { max: 100_000, windowMs: 60_000 },
  commentRead: { max: 100_000, windowMs: 60_000 },
  commentSearch: { max: 100_000, windowMs: 60_000 },
  mention: { max: 100_000, windowMs: 60_000 },
  widgetIp: { max: 100_000, windowMs: 60_000 },
  widgetWriteIp: { max: 100_000, windowMs: 60_000 },
  widgetSessionIp: { max: 100_000, windowMs: 60_000 },
  widgetGuestsProject: { max: 100_000, windowMs: 60_000 },
  publicWritesProject: { max: 100_000, windowMs: 60_000 },
  widgetConnectIp: { max: 100_000, windowMs: 60_000 },
  instanceLookup: { max: 100_000, windowMs: 60_000 },
  uploadWrite: { max: 100_000, windowMs: 60_000 },
  uploadBytes: { max: 10_000_000, windowMs: 60_000 },
  uploadIp: { max: 100_000, windowMs: 60_000 },
  uploadBytesProject: { max: 10_000_000, windowMs: 60_000 },
  attachmentRead: { max: 100_000, windowMs: 60_000 },
  notificationPrefs: { max: 100_000, windowMs: 60_000 },
  unsubscribeIp: { max: 100_000, windowMs: 60_000 },
  guestEmailLink: { max: 100_000, windowMs: 60_000 },
  guestEmailIp: { max: 100_000, windowMs: 60_000 },
  guestEmailAddress: { max: 100_000, windowMs: 60_000 },
  logoWrite: { max: 100_000, windowMs: 60_000 },
  logoRead: { max: 100_000, windowMs: 60_000 },
  mcpUnauthIp: { max: 100_000, windowMs: 60_000 },
  webhookManage: { max: 100_000, windowMs: 60_000 },
  billingCheckout: { max: 10, windowMs: 600000 },
  billingPortal: { max: 10, windowMs: 600000 },
  billingPlan: { max: 5, windowMs: 3600000 },
  billingWebhookIp: { max: 600, windowMs: 60000 },
  billingLookup: { max: 10, windowMs: 600000 },
  webhookSend: { max: 100_000, windowMs: 60_000 },
};

export interface SignedIn {
  userId: string;
  /** `name=value` of the session cookie, ready for a Cookie header. */
  cookie: string;
  /** The signed token from `set-auth-token`, for `Authorization: Bearer`. */
  bearer: string;
}

export interface TestApp {
  app: ReturnType<typeof createApp>;
  db: Db;
  auth: Auth;
  config: Config;
  mailer: Mailer | RecordingMailer | OutboxMailer;
  /** The app's event registry: register a recording listener with `events.on`. */
  events: Events;
  /** The app's screenshot storage. */
  storage: Storage;
  url: string;
  /** Rebuilds the app and auth over the same database, e.g. with other env. */
  rebuild(options?: BuildOptions): TestApp;
  request(path: string, init?: RequestInit): Promise<Response>;
  signUp(
    email: string,
    init?: { name?: string; headers?: Record<string, string> },
  ): Promise<Response>;
  signIn(email: string, password?: string): Promise<SignedIn>;
  /** Signs up and signs in; fails the test if either does not work. */
  user(email: string, name?: string): Promise<SignedIn>;
  /**
   * Opens an emailed link the way a person does (review N4): GET shows the confirmation page,
   * then its button POSTs the token back from our origin. Returns the POST's response.
   * `cookie` is what the browser holds (e.g. the sign-up binding).
   */
  confirmLink(link: string, cookie?: string): Promise<Response>;
  close(): Promise<void>;
}

/** Same-origin headers the dashboard would send. */
export const jsonHeaders = (extra: Record<string, string> = {}) => ({
  "content-type": "application/json",
  origin: TEST_ORIGIN,
  ...extra,
});

export function sessionCookie(res: Response): string {
  const cookie = res.headers
    .getSetCookie()
    .map((c) => c.split(";")[0] ?? "")
    .find((c) => c.startsWith("overmark.session_token="));
  if (!cookie) throw new Error(`no session cookie (status ${res.status})`);
  return cookie;
}

/** `name=value` of the sign-up binding cookie (email on), for opening the verification link. */
export function bindingCookie(res: Response): string {
  const cookie = res.headers
    .getSetCookie()
    .map((c) => c.split(";")[0] ?? "")
    .find((c) => c.startsWith(`${SIGNUP_BINDING_COOKIE}=`));
  if (!cookie) throw new Error(`no sign-up binding cookie (status ${res.status})`);
  return cookie;
}

/** A fresh, migrated database with the app, Better Auth and a mailer over it. */
export async function createTestApp(options: TestAppOptions = {}): Promise<TestApp> {
  const testDb = await createTestDatabase();
  const paths = options.browserAssets ? resolvePaths() : fixturePaths();
  if (options.migrate !== false) await migrate(testDb.url, paths.migrationsFolder);
  const db = createDb(testDb.url, {
    max: options.poolMax ?? 20,
    guardTransactions: options.guardTransactions ?? true,
    timeouts: options.dbTimeouts,
  });
  if (options.openSignup) {
    await db.insert(schema.instanceSetting).values({ key: "settings", value: { signup: "open" } });
  }
  const journal = readMigrationJournal(paths.migrationsFolder);
  let closed = false;
  const defaultStorage = options.storage ?? tempLocalStorage();
  await defaultStorage.check();

  const build = (opts: BuildOptions): TestApp => {
    const smtpEnv = opts.transport
      ? { SMTP_HOST: "smtp.test.invalid", SMTP_FROM: "overmark@x.test" }
      : {};
    const config = testConfig({ DATABASE_URL: testDb.url, ...smtpEnv, ...opts.env });
    const logger = opts.logger ?? pino({ level: "silent" });
    const mailer =
      opts.transport || config.mailCaptureDir
        ? createMailer({ db, config, logger, transport: opts.transport })
        : opts.email
          ? createRecordingMailer()
          : disabledMailerForTests();
    const auth = createAuth({ db, config, mailer, logger });
    const events = opts.events ?? createEvents();
    const storage = opts.storage ?? defaultStorage;
    const app = createApp({
      db,
      auth,
      config,
      mailer,
      journal,
      paths,
      logger,
      rateLimits: opts.rateLimits ?? TEST_RATE_LIMITS,
      plans: opts.plans,
      events,
      captcha: opts.captcha,
      storage,
      polar: opts.polar,
      webhooks: opts.webhooks,
    });
    const request = (path: string, init?: RequestInit) =>
      Promise.resolve(app.request(path.startsWith("http") ? path : `${TEST_ORIGIN}${path}`, init));
    const t: TestApp = {
      app,
      db,
      auth,
      config,
      mailer,
      events,
      storage,
      url: testDb.url,
      rebuild: (next = {}) => build({ ...opts, ...next }),
      request,
      signUp: (email, init = {}) =>
        request("/api/auth/sign-up/email", {
          method: "POST",
          headers: jsonHeaders(init.headers),
          body: JSON.stringify({
            email,
            password: TEST_PASSWORD,
            name: init.name ?? email.split("@")[0],
          }),
        }),
      async signIn(email, password = TEST_PASSWORD) {
        const res = await request("/api/auth/sign-in/email", {
          method: "POST",
          headers: jsonHeaders(),
          body: JSON.stringify({ email, password }),
        });
        if (res.status !== 200)
          throw new Error(`sign-in failed: ${res.status} ${await res.text()}`);
        const body = (await res.json()) as { user: { id: string } };
        const bearer = res.headers.get("set-auth-token");
        if (!bearer) throw new Error("no set-auth-token header");
        return { userId: body.user.id, cookie: sessionCookie(res), bearer };
      },
      async user(email, name) {
        const res = await t.signUp(email, { name });
        if (res.status !== 200)
          throw new Error(`sign-up failed: ${res.status} ${await res.text()}`);
        return t.signIn(email);
      },
      async confirmLink(link, cookie) {
        const url = new URL(link, TEST_ORIGIN);
        const page = await request(`${url.pathname}${url.search}`, {
          headers: cookie ? { cookie } : {},
        });
        if (page.status !== 200) throw new Error(`link page answered ${page.status}`);
        const html = await page.text();
        const token = /name="token" value="([^"]+)"/.exec(html)?.[1];
        if (!token) throw new Error("no confirmation form on the link page");
        return request(url.pathname, {
          method: "POST",
          headers: {
            "content-type": "application/x-www-form-urlencoded",
            origin: TEST_ORIGIN,
            ...(cookie ? { cookie } : {}),
          },
          body: new URLSearchParams({ token }).toString(),
        });
      },
      async close() {
        if (closed) return;
        closed = true;
        await db.$client.end({ timeout: 5 });
        await testDb.drop();
      },
    };
    return t;
  };
  return build(options);
}

function disabledMailerForTests(): Mailer {
  return { enabled: false, send: async () => ({ queued: false }) };
}
