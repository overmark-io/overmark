import { type Db, schema } from "@overmark/db";
import { ApiError } from "@overmark/shared";
import type { Context, Next } from "hono";
import { serialize } from "hono/utils/cookie";
import type { Auth } from "../auth/auth";
import { CLIENT_IP_HEADER, eqLower, suppressMagicMail } from "../auth/auth";
import { FACTOR_PATHS, guardAccount } from "../auth/factor";
import {
  addBinding,
  bindingCookieOptions,
  readCookies,
  SIGNUP_BINDING_COOKIE,
  type SignupCapture,
  signupCapture,
} from "../auth/signup-binding";
import type { Config } from "../config";
import type { Logger } from "../logger";
import type { Mailer } from "../mail/types";
import { readAuthBody } from "./auth-body";
import { clientIp } from "./client-ip";
import type { Limiter } from "./rate-limit";

// Better Auth's HTTP surface is an allowlist (design §2.2). Everything else under /api/auth,
// including every /organization/* and /api-key/* endpoint, answers our 404. Server-side
// `auth.api.*` calls are unaffected.

export const AUTH_BASE_PATH = "/api/auth";

export const ALWAYS_ALLOWED = [
  "/ok",
  "/error",
  "/sign-up/email",
  "/sign-in/email",
  "/sign-out",
  "/get-session",
  "/list-sessions",
  "/revoke-session",
  "/revoke-sessions",
  "/revoke-other-sessions",
  "/change-password",
  "/update-user",
] as const;

export const EMAIL_ONLY = [
  "/send-verification-email",
  "/verify-email",
  "/request-password-reset",
  "/reset-password",
  "/reset-password/:token",
  "/sign-in/magic-link",
  "/magic-link/verify",
] as const;

const RESET_WITH_TOKEN = /^\/reset-password\/[^/]+$/;

/** The allowlist entry a path after /api/auth falls under, or null. */
export function allowlistEntry(subPath: string): string | null {
  if (RESET_WITH_TOKEN.test(subPath)) return "/reset-password/:token";
  const all: readonly string[] = [...ALWAYS_ALLOWED, ...EMAIL_ONLY];
  return all.includes(subPath) ? subPath : null;
}

export function isEmailOnly(entry: string): boolean {
  return (EMAIL_ONLY as readonly string[]).includes(entry);
}

/**
 * What the request log shows for a path: never a token (review V9). The path is cut at the
 * first `?`, or `%3F` / `%3f` (a link whose `?` a mail client or proxy encoded arrives as part
 * of the path); anything after a known /api/auth entry is shortened to `/…`, and a reset
 * token in the path becomes `:token`. Hono's `c.req.path` may already have decoded `%3F` to
 * `?`; both forms are cut.
 */
export function loggablePath(path: string): string {
  const cut = path.search(/\?|%3f/i);
  const bare = cut === -1 ? path : path.slice(0, cut);
  if (!bare.startsWith(`${AUTH_BASE_PATH}/`)) return bare;
  if (bare.startsWith(`${AUTH_BASE_PATH}/reset-password/`)) {
    return `${AUTH_BASE_PATH}/reset-password/:token`;
  }
  const sub = bare.slice(AUTH_BASE_PATH.length);
  if (allowlistEntry(sub)) return bare;
  const known = [...ALWAYS_ALLOWED, ...EMAIL_ONLY].find(
    (entry) => !entry.includes(":") && sub.startsWith(`${entry}/`),
  );
  return known ? `${AUTH_BASE_PATH}${known}/…` : `${AUTH_BASE_PATH}/…`;
}

export function createAuthGate(options: { emailEnabled: boolean; cloud?: boolean }) {
  return async (c: Context, next: Next) => {
    const subPath = c.req.path.slice(AUTH_BASE_PATH.length) || "/";
    const entry = options.cloud && FACTOR_PATHS.has(subPath) ? subPath : allowlistEntry(subPath);
    if (entry && isEmailOnly(entry) && !options.emailEnabled) {
      throw new ApiError("email_disabled", "Email is not configured on this instance.");
    }
    if (!entry) throw new ApiError("not_found", "No such API route.");
    // A widget token works on the widget API only (widget design §4.6), never as a session.
    const bearer = c.req.header("authorization") ?? "";
    if (/^bearer\s+omw_/i.test(bearer)) {
      throw new ApiError("unauthenticated", "This token only works in the widget.");
    }
    await next();
  };
}

/** The request Better Auth gets: our client-address header, never the client's own. */
export function authHeaders(c: Context, trustedProxyHops: number): Headers {
  const headers = new Headers(c.req.raw.headers);
  headers.delete(CLIENT_IP_HEADER);
  const ip = clientIp(c, trustedProxyHops);
  if (ip) headers.set(CLIENT_IP_HEADER, ip);
  return headers;
}

/**
 * Hands the request to Better Auth with `x-overmark-client-ip` set by us from the trusted
 * proxy hop; any value the client sent is dropped, so it cannot spoof its rate-limit key.
 * The JSON body is validated first (review N5). With email on, every successful sign-up
 * answer carries the sign-up binding cookie (review C1, N6): a real binding when the sign-up
 * created the account, otherwise a decoy, so the answer does not tell a new address from a
 * registered one; a decoy never pushes out a binding (review V4).
 */
export function createAuthHandler(
  auth: Auth,
  options: {
    mailer: Mailer;
    limiter: Limiter;
    logger: Logger;
    trustedProxyHops: number;
    emailEnabled: boolean;
    db: Db;
    config: Pick<Config, "authSecret" | "publicUrl" | "cloud" | "instanceAdminEmail">;
  },
) {
  let nextAlert = 0;
  async function chargeSignup(headers: Headers) {
    options.limiter.hit("signupIpDay", headers.get(CLIENT_IP_HEADER) ?? "unknown");
    try {
      options.limiter.hit("signupGlobalHour", "instance");
    } catch (error) {
      const to = options.config.instanceAdminEmail;
      if (to && Date.now() >= nextAlert) {
        nextAlert = Date.now() + 3600000;
        options.logger.error("Cloud sign-up hourly limit reached");
        await options.mailer
          .send({
            to,
            template: "signup-alert",
            payload: { url: `${options.config.publicUrl}/admin/settings` },
          })
          .catch(() => options.logger.error("Could not queue sign-up alert"));
      }
      throw error;
    }
  }
  return async (c: Context) => {
    const subPath = c.req.path.slice(AUTH_BASE_PATH.length) || "/";
    const headers = authHeaders(c, options.trustedProxyHops);
    const body = await readAuthBody(subPath, c.req.raw);
    let suppressMail = false;
    if (options.config.cloud) {
      if (
        body &&
        c.req.method === "POST" &&
        (subPath === "/sign-up/email" || subPath === "/sign-in/magic-link")
      ) {
        const email = JSON.parse(body)?.email;
        const [existing] =
          typeof email === "string"
            ? await options.db
                .select({ id: schema.user.id })
                .from(schema.user)
                .where(eqLower(email))
                .limit(1)
            : [];
        if (!existing) {
          try {
            await chargeSignup(headers);
          } catch (error) {
            if (
              subPath !== "/sign-in/magic-link" ||
              !(error instanceof ApiError) ||
              error.code !== "rate_limited"
            )
              throw error;
            suppressMail = true;
          }
        }
      }
      if (FACTOR_PATHS.has(subPath)) {
        c.header("Cache-Control", "no-store");
        const input = body ? JSON.parse(body) : null;
        if (
          input?.trustDevice ||
          input?.disableSession ||
          (input?.method && input.method !== "totp")
        )
          throw new ApiError("validation", "Use TOTP or a backup code, without device trust.");
      }
      if (
        FACTOR_PATHS.has(subPath) ||
        [
          "/change-password",
          "/update-user",
          "/list-sessions",
          "/revoke-session",
          "/revoke-sessions",
          "/revoke-other-sessions",
        ].includes(subPath)
      ) {
        const session = await auth.api.getSession({ headers });
        if (session) await guardAccount(options.db, subPath, session);
      }
    }
    const request = new Request(c.req.raw.url, {
      method: c.req.method,
      headers,
      body: body === null || c.req.method === "GET" || c.req.method === "HEAD" ? undefined : body,
    });
    if (suppressMail) return suppressMagicMail.run(true, () => auth.handler(request));
    if (!options.emailEnabled || subPath !== "/sign-up/email") {
      return auth.handler(request);
    }
    const capture: SignupCapture = {};
    const response = await signupCapture.run(capture, () => auth.handler(request));
    if (response.status !== 200) return response;
    const value = addBinding(
      options.config.authSecret,
      readCookies(c.req.header("cookie"), SIGNUP_BINDING_COOKIE),
      capture.userId ?? null,
    );
    const out = new Response(response.body, response);
    out.headers.append(
      "set-cookie",
      serialize(SIGNUP_BINDING_COOKIE, value, bindingCookieOptions(options.config)),
    );
    return out;
  };
}
