import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { brotliCompress, gzip, constants as zlib } from "node:zlib";
import { serveStatic } from "@hono/node-server/serve-static";
import { type Db, getMigrationStatus, type MigrationEntry } from "@overmark/db";
import { ApiError, type ApiErrorBody, type HealthResponse } from "@overmark/shared";
import { MCP_PATH } from "@overmark/shared/mcp";
import { type Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import pkg from "../package.json" with { type: "json" };
import type { Auth } from "./auth/auth";
import { createPolar, type Polar } from "./billing/polar";
import { webhook } from "./billing/webhook";
import type { Config } from "./config";
import { createEvents, type Events } from "./events";
import {
  AUTH_BASE_PATH,
  authHeaders,
  createAuthGate,
  createAuthHandler,
  loggablePath,
} from "./http/auth-routes";
import { type Captcha, noCaptcha } from "./http/captcha";
import { EMAIL_LINK_PATHS, emailLinkConfirm, emailLinkPage } from "./http/email-links";
import { createErrorHandler } from "./http/errors";
import { guestEmailRoutes } from "./http/guest-email";
import { createLimiter, DEFAULT_RATE_LIMITS, type RateLimits } from "./http/rate-limit";
import { unsubscribeRoutes } from "./http/unsubscribe";
import { v1Routes } from "./http/v1";
import { UPLOAD_PATH } from "./http/v1/uploads";
import { widgetConnectRoutes } from "./http/widget-connect";
import type { Logger } from "./logger";
import { isOutboxMailer } from "./mail/mailer";
import type { Mailer } from "./mail/types";
import { mcpRoutes } from "./mcp/route";
import { notificationListener } from "./notifications/listener";
import type { ServerPaths } from "./paths";
import { createInstanceAccessLog } from "./permissions/authorize";
import { createPlans, type Plans } from "./plans";
import { createOffStorage } from "./storage/off";
import type { Storage } from "./storage/types";
import { webhookListener } from "./webhooks/listener";
import type { Resolver } from "./webhooks/ssrf";
import { createWebhookWorker, type WebhookWorker } from "./webhooks/worker";

export interface AppDeps {
  polar?: Polar;
  db: Db;
  auth: Auth;
  config: Config;
  mailer: Mailer;
  journal: MigrationEntry[];
  paths: ServerPaths;
  logger: Logger;
  /** Reported by /api/health; defaults to package.json's version. */
  version?: string;
  /** Health check gives up on the database after this long. */
  healthTimeoutMs?: number;
  /** Plan limits; defaults to `createPlans(config)`. */
  plans?: Plans;
  /** Limits of the in-memory limiter for invite endpoints. */
  rateLimits?: RateLimits;
  /** Comment events (comments design §9); defaults to `createEvents()` with no listener. */
  events?: Events;
  /** Captcha for public guests; defaults to `noCaptcha` (fails closed). */
  captcha?: Captcha;
  /** Screenshot files (screenshots design §1); defaults to storage that is off. */
  storage?: Storage;
  /**
   * Webhooks (MCP and webhooks design §3.4): the worker (started by `index.ts`; default one that
   * is not started, so only test sends go out at once) and the DNS of the URL check.
   */
  webhooks?: { worker?: WebhookWorker; resolve?: Resolver };
}

/** Largest request body accepted under /api/v1 and /api/auth (design §8.3, review M4). */
export const MAX_BODY_BYTES = 64 * 1024;

// The loader URL is unversioned and embedded on customer sites, so caches must revalidate soon
// after an upgrade; the ETag makes those revalidations cheap 304s. The bundle's name carries its
// content hash, so it never changes (widget design §1.1).
const WIDGET_CACHE_CONTROL = "public, max-age=300";
const BUNDLE_CACHE_CONTROL = "public, max-age=31536000, immutable";
// The main bundle and the lazily imported capture chunk (screenshots design §4.1).
const BUNDLE_FILE = /^(?:app\.[0-9a-f]{16}\.js|capture\.[0-9a-f]{16}\.mjs)$/;

/** The SPA's Content-Security-Policy (dashboard design SA8): no inline script or style. */
export const SPA_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";

/** Headers of every SPA response; the CSP only on documents. */
export function spaHeaders(document: boolean) {
  return {
    ...(document ? { "Content-Security-Policy": SPA_CSP } : {}),
    "X-Frame-Options": "DENY",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "same-origin",
    "Cross-Origin-Opener-Policy": "same-origin",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
  };
}

/** The theme cookie the SPA sets: `light` or `dark`, anything else ignored. */
export const THEME_COOKIE = "overmark-theme";

export function readThemeCookie(header: string | undefined): "light" | "dark" | null {
  for (const part of (header ?? "").split(";")) {
    const [name, value] = part.trim().split("=");
    if (name === THEME_COOKIE && (value === "light" || value === "dark")) return value;
  }
  return null;
}

/** `data-theme` on the document's `<html>` tag, replacing one the file may carry. */
export function withTheme(html: string, theme: "light" | "dark"): string {
  return html.replace(/<html\b([^>]*)>/i, (_tag, attrs: string) => {
    const rest = attrs.replace(/\sdata-theme="[^"]*"/i, "");
    return `<html${rest} data-theme="${theme}">`;
  });
}

const brotli = promisify(brotliCompress);
const gzipAsync = promisify(gzip);

const apiError = (code: string, message: string): ApiErrorBody => ({ error: { code, message } });

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`timed out after ${ms}ms`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function etagMatches(header: string | undefined, etag: string): boolean {
  if (!header) return false;
  return header.split(",").some((tag) => {
    const t = tag.trim();
    return t === "*" || t.replace(/^W\//, "") === etag;
  });
}

interface StaticFile {
  mtimeMs: number;
  size: number;
  body: Buffer;
  br: Buffer;
  gz: Buffer;
  etag: string;
}

/**
 * Reads a widget file once per change on disk (dev rebuilds it in watch mode) and keeps its
 * ETag plus a Brotli (quality 11) and a gzip (level 9) copy (widget design §1.2).
 */
function createStaticFiles() {
  const cache = new Map<string, Promise<StaticFile>>();
  return async (file: string): Promise<StaticFile | undefined> => {
    const info = await stat(file).catch(() => undefined);
    if (!info?.isFile()) return undefined;
    const known = cache.get(file);
    if (known) {
      const value = await known.catch(() => undefined);
      if (value && value.mtimeMs === info.mtimeMs && value.size === info.size) return value;
    }
    const loading = (async () => {
      const body = await readFile(file);
      const [br, gz] = await Promise.all([
        brotli(body, {
          params: {
            [zlib.BROTLI_PARAM_QUALITY]: 11,
            [zlib.BROTLI_PARAM_MODE]: zlib.BROTLI_MODE_TEXT,
          },
        }),
        gzipAsync(body, { level: 9 }),
      ]);
      const hash = createHash("sha256").update(body).digest("base64url").slice(0, 27);
      return { mtimeMs: info.mtimeMs, size: info.size, body, br, gz, etag: hash };
    })();
    cache.set(file, loading);
    return loading;
  };
}

/** `br`, then `gzip`, when the client accepts it (a `q=0` refuses). */
function pickEncoding(header: string | undefined): "br" | "gzip" | null {
  const accepted = new Map<string, number>();
  for (const part of (header ?? "").split(",")) {
    const [name, ...params] = part.trim().toLowerCase().split(";");
    if (!name) continue;
    const q = params.map((p) => p.trim()).find((p) => p.startsWith("q="));
    accepted.set(name, q ? Number(q.slice(2)) || 0 : 1);
  }
  const ok = (name: string) => (accepted.get(name) ?? accepted.get("*") ?? 0) > 0;
  if (ok("br")) return "br";
  if (ok("gzip")) return "gzip";
  return null;
}

/** Event registries that already carry the notification listener. */
const notifying = new WeakSet<Events>();
/** Event registries that carry the webhook listener, with the worker its pokes go to. */
const hooked = new WeakMap<Events, { worker: WebhookWorker }>();

export function createApp(deps: AppDeps) {
  const { db, auth, config, mailer, journal, paths, logger } = deps;
  const sql = db.$client;
  const healthTimeoutMs = deps.healthTimeoutMs ?? 2000;
  const version = deps.version ?? pkg.version;
  const storage = deps.storage ?? createOffStorage();
  const app = new Hono();

  app.use(async (c, next) => {
    if (c.req.path === "/api/health") return next();
    const start = performance.now();
    await next();
    logger.info(
      {
        method: c.req.method,
        path: loggablePath(c.req.path),
        status: c.res.status,
        ms: Math.round(performance.now() - start),
      },
      "request",
    );
  });

  // Every API response is JSON (or empty) that a client must treat as data: a browser must
  // never sniff it into HTML or script (comments review, rendering). Set before the handler so
  // error responses built by `onError` carry it too, and again on the finished response.
  app.use("/api/*", async (c, next) => {
    c.header("X-Content-Type-Options", "nosniff");
    await next();
    c.res.headers.set("X-Content-Type-Options", "nosniff");
  });

  // Docker polls this every few seconds, so log state changes only, not every failure.
  let lastHealth: string | undefined;
  const reportHealth = (body: HealthResponse, error?: unknown) => {
    const state = `${body.db}/${body.migrations}`;
    if (state === lastHealth) return;
    if (body.status === "ok") {
      if (lastHealth !== undefined) logger.info("health check: ok again");
    } else {
      const err = error instanceof Error ? error.message || error.name : error;
      logger.warn({ db: body.db, migrations: body.migrations, err }, "health check failing");
    }
    lastHealth = state;
  };

  app.get("/api/health", async (c) => {
    let body: HealthResponse;
    try {
      const migrations = await withTimeout(getMigrationStatus(sql, journal), healthTimeoutMs);
      body = {
        status: migrations === "ok" ? "ok" : "error",
        version,
        db: "ok",
        migrations,
        storage: storage.state().state,
      };
      reportHealth(body);
    } catch (error) {
      body = {
        status: "error",
        version,
        db: "error",
        migrations: "unknown",
        storage: storage.state().state,
      };
      reportHealth(body, (error as { code?: string }).code ?? error);
    }
    c.header("Cache-Control", "no-store");
    return c.json(body, body.status === "ok" ? 200 : 503);
  });

  app.onError(createErrorHandler(logger));

  // Every JSON body this API takes is a few hundred bytes; refuse large ones before parsing.
  const limitBody = bodyLimit({
    maxSize: MAX_BODY_BYTES,
    onError: () => {
      throw new ApiError(
        "payload_too_large",
        `Request bodies are limited to ${MAX_BODY_BYTES / 1024} kB.`,
      );
    },
  });
  app.use(`${AUTH_BASE_PATH}/*`, limitBody);
  // The two upload routes take raw images up to 2 MiB under their own limit (screenshots §3.3).
  app.use("/api/v1/*", (c, next) => (UPLOAD_PATH.test(c.req.path) ? next() : limitBody(c, next)));

  // The emailed links (review N4): GET shows a page, only its POST acts. Registered before the
  // general Better Auth route, so a bare GET never reaches Better Auth's state-changing GET.
  const limiter = createLimiter(deps.rateLimits ?? DEFAULT_RATE_LIMITS);
  const authGate = createAuthGate({ emailEnabled: mailer.enabled, cloud: config.cloud });
  const linkDeps = {
    auth,
    config,
    logger,
    prepare: (c: Parameters<typeof authHeaders>[0]) => authHeaders(c, config.trustedProxyHops),
  };
  for (const kind of ["verify", "magic"] as const) {
    app.get(EMAIL_LINK_PATHS[kind], authGate, emailLinkPage(kind));
    app.post(EMAIL_LINK_PATHS[kind], authGate, emailLinkConfirm(kind, linkDeps));
  }

  app.all(
    `${AUTH_BASE_PATH}/*`,
    authGate,
    createAuthHandler(auth, {
      mailer,
      limiter,
      logger,
      db,
      trustedProxyHops: config.trustedProxyHops,
      emailEnabled: mailer.enabled,
      config,
    }),
  );

  const events = deps.events ?? createEvents();
  // Notification emails (notifications design §0): only with a mailer that really sends, so with
  // email off nothing is ever queued and turning it on later mails nothing old. Once per
  // registry, also when an app is rebuilt over the same one.
  if (isOutboxMailer(mailer) && !notifying.has(events)) {
    notifying.add(events);
    events.on(notificationListener({ windowSeconds: config.notifyDigestSeconds, logger }));
  }
  // Webhooks (MCP and webhooks design §3.2): always, once per registry; a rebuilt app over the
  // same registry moves the listener's pokes to its own worker.
  const worker =
    deps.webhooks?.worker ??
    createWebhookWorker({ db, logger, config, resolve: deps.webhooks?.resolve });
  const hook = hooked.get(events);
  if (hook) {
    hook.worker = worker;
  } else {
    const target = { worker };
    hooked.set(events, target);
    events.on(
      webhookListener({ publicUrl: config.publicUrl, logger, poke: () => target.worker.poke() }),
    );
  }
  const polar =
    config.billing && config.polar ? (deps.polar ?? createPolar(config.polar)) : undefined;
  const v1Deps = {
    polar,
    db,
    auth,
    config,
    mailer,
    plans: deps.plans ?? createPlans(config),
    limiter,
    instanceAccess: createInstanceAccessLog(),
    events,
    captcha: deps.captcha ?? noCaptcha,
    logger,
    storage,
    webhooks: { worker, resolve: deps.webhooks?.resolve },
  };
  if (polar) app.route("/api/billing/polar", webhook(v1Deps, polar));
  app.route("/api/v1", v1Routes(v1Deps));

  // The MCP server (MCP design §1.2): API keys only, the same services as /api/v1.
  app.route(MCP_PATH, mcpRoutes(v1Deps));

  app.all("/api/*", (c) => c.json(apiError("not_found", "No such API route."), 404));

  // Unsubscribe and the guest email pages (notifications design §3.4, §4.2), server pages
  // before the dashboard's handler.
  unsubscribeRoutes(app, { db, config, limiter });
  guestEmailRoutes(app, { db, config, limiter, mailer });

  // The widget's account sign-in popup (widget design §4.6), before the dashboard's handler.
  widgetConnectRoutes(app, {
    db,
    auth,
    config,
    logger,
    limiter,
    emailEnabled: mailer.enabled,
  });

  // Loader and bundle (widget design §1.2): any site may load them (CORS `*`, CORP
  // cross-origin for pages with COEP), always as JavaScript, compressed once per file change.
  const staticFiles = createStaticFiles();
  const widgetDir = dirname(paths.widgetFile);
  const serveWidgetFile = async (
    c: Context,
    file: string,
    cacheControl: string,
  ): Promise<Response | undefined> => {
    const found = await staticFiles(file);
    if (!found) return undefined;
    const encoding = pickEncoding(c.req.header("Accept-Encoding"));
    const etag = `"${found.etag}${encoding === "br" ? "-br" : encoding === "gzip" ? "-gz" : ""}"`;
    const headers: Record<string, string> = {
      "Cache-Control": cacheControl,
      ETag: etag,
      Vary: "Accept-Encoding",
      "Access-Control-Allow-Origin": "*",
      "Cross-Origin-Resource-Policy": "cross-origin",
      "X-Content-Type-Options": "nosniff",
      "Content-Type": "text/javascript; charset=utf-8",
    };
    if (etagMatches(c.req.header("If-None-Match"), etag)) return c.body(null, 304, headers);
    if (encoding) headers["Content-Encoding"] = encoding === "br" ? "br" : "gzip";
    const body = encoding === "br" ? found.br : encoding === "gzip" ? found.gz : found.body;
    return c.body(new Uint8Array(body), 200, headers);
  };

  // Hono answers HEAD from GET routes and drops the body.
  app.get("/w.js", async (c) => {
    const res = await serveWidgetFile(c, paths.widgetFile, WIDGET_CACHE_CONTROL);
    if (res) return res;
    logger.error({ file: paths.widgetFile }, "widget bundle not found; run pnpm build");
    return c.text("Widget not built.", 404, { "Cache-Control": "no-store" });
  });

  app.get("/w/:file", async (c) => {
    const name = c.req.param("file");
    const res = BUNDLE_FILE.test(name)
      ? await serveWidgetFile(c, join(widgetDir, name), BUNDLE_CACHE_CONTROL)
      : undefined;
    return res ?? c.text("Not found.", 404, { "Cache-Control": "no-store" });
  });

  // Dashboard SPA (dashboard design SA8). Vite's hashed files under /assets never change, so
  // cache them for good; everything else revalidates so a new deploy is picked up. Every
  // document (`/`, `/index.html` and client routes) goes through `serveDocument`, which also
  // paints an explicit theme from the `overmark-theme` cookie without an inline script.
  // (serveStatic's onFound runs after the response is built, so set headers here instead.)
  const dashboardStatic = serveStatic({ root: paths.dashboardDir });
  const serveDocument = async (c: Context) => {
    const html = await readFile(join(paths.dashboardDir, "index.html"), "utf8").catch(
      () => undefined,
    );
    if (html === undefined) {
      logger.error({ dir: paths.dashboardDir }, "dashboard build not found; run pnpm build");
      return c.text("Dashboard not built.", 404, spaHeaders(false));
    }
    const theme = readThemeCookie(c.req.header("cookie"));
    const body = theme ? withTheme(html, theme) : html;
    return c.html(body, 200, { ...spaHeaders(true), "Cache-Control": "no-cache" });
  };
  app.get("/", serveDocument);
  app.get("/index.html", serveDocument);
  app.use("/*", async (c, next) => {
    const res = await dashboardStatic(c, next);
    if (res?.ok) {
      res.headers.set(
        "Cache-Control",
        c.req.path.startsWith("/assets/") ? "public, max-age=31536000, immutable" : "no-cache",
      );
      for (const [name, value] of Object.entries(spaHeaders(false))) {
        res.headers.set(name, value);
      }
    }
    return res;
  });

  // Client-side routes (no file extension) get index.html; missing files stay 404.
  app.get("/*", async (c) => {
    if (/\.[a-z0-9]+$/i.test(c.req.path)) return c.text("Not found.", 404);
    return serveDocument(c);
  });

  return app;
}
