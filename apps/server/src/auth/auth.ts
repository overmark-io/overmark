import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import { drizzleAdapter } from "@better-auth/drizzle-adapter";
import { type Db, schema } from "@overmark/db";
import { betterAuth } from "better-auth";
import { APIError, createEmailVerificationToken } from "better-auth/api";
import { sql } from "drizzle-orm";
import type { Config } from "../config";
import { createLimiter, DEFAULT_RATE_LIMITS, scaleRateLimits } from "../http/rate-limit";
import type { Logger } from "../logger";
import type { Mailer } from "../mail/types";
import { safeError } from "../safe-error";
import { claimAdmin, getAdminId } from "../services/instance";
import { authPlugins, factorFields, MAGIC_LINK_EXPIRES_IN_SECONDS } from "./plugins";
import {
  hasBinding,
  linkCapture,
  readCookies,
  resetUnprovenProfile,
  revokeUnprovenAccess,
  SIGNUP_BINDING_COOKIE,
  SIGNUP_BINDING_MAX_AGE_SECONDS,
  signupCapture,
} from "./signup-binding";
import { grantScope, signupAllowed, signupClosedError } from "./signup-gate";

/** Better Auth reads the client address only from this header, which `withClientIp` sets. */
export const CLIENT_IP_HEADER = "x-overmark-client-ip";

// Suppress delivery, not Better Auth's validation, IP rate limit or generic response.
export const suppressMagicMail = new AsyncLocalStorage<boolean>();

export const DEV_DASHBOARD_ORIGIN = "http://localhost:5173";

/** Better Auth's endpoint path for a magic link, as hooks see it in `ctx.path`. */
const MAGIC_LINK_VERIFY_PATH = "/magic-link/verify";

export interface AuthDeps {
  db: Db;
  config: Config;
  mailer: Mailer;
  logger: Logger;
}

export function trustedOrigins(config: Pick<Config, "publicUrl" | "nodeEnv">): string[] {
  const origins = [new URL(config.publicUrl).origin];
  if (config.nodeEnv === "development") origins.push(DEV_DASHBOARD_ORIGIN);
  return origins;
}

/**
 * Better Auth configured as design §2.1. It authenticates only; access to organizations and
 * projects is decided by our own permission check.
 */
export function createAuth({ db, config, mailer, logger }: AuthDeps) {
  const origin = new URL(config.publicUrl).origin;
  const log = logger.child({ component: "auth" });

  // Better Auth's docs advise not awaiting email sends inside its callbacks (timing leaks).
  const mailLimits = createLimiter(scaleRateLimits(DEFAULT_RATE_LIMITS, config.rateLimitScale));
  const enqueue = (
    email: string,
    send: () => Promise<unknown>,
    bucket: "magicSignInAddress" | "accountEmailAddress" = "accountEmailAddress",
  ) => {
    // Apply at actual delivery, including automatic resends on password sign-in. Don't disclose
    // whether an account exists by changing the response when an email is suppressed.
    if (config.cloud) {
      const hash = createHash("sha256")
        .update(
          email
            .trim()
            .toLowerCase()
            .replace(/\+[^@]*@/, "@"),
        )
        .digest("hex");
      try {
        mailLimits.hit(bucket, hash);
      } catch {
        return;
      }
    }
    void send().catch((error) => log.error({ err: safeError(error) }, "could not queue an email"));
  };

  // With email on only a verified account can claim (review C1), so this also runs after
  // every verification.
  const claim = async () => {
    if ((await getAdminId(db)) !== null) return;
    const claimed = await claimAdmin(db, config, { emailEnabled: mailer.enabled });
    if (claimed) log.info({ userId: claimed }, "instance admin claimed");
  };

  return betterAuth({
    appName: "Overmark",
    baseURL: origin,
    basePath: "/api/auth",
    secret: config.authSecret,
    trustedOrigins: trustedOrigins(config),
    database: drizzleAdapter(db, { provider: "pg", schema }),
    // Review N5: Better Auth passes errors (failed statements with their parameters, stack
    // traces) as logger arguments; only their type, message and code reach our log.
    logger: {
      level: "warn",
      log: (level, message, ...args) => {
        // A key over its own rate limit is normal throttling (we answer 429), and a wrong,
        // expired or deleted key is a plain 401: neither is an error an alert should fire on
        // (review L10). Anyone can send a bad key, so logging it as an error lets strangers
        // page the operator.
        const effective =
          level === "error" &&
          (args.some(isRateLimited) ||
            (message.includes("validate API key") && args.some(isRejectedKey)))
            ? "info"
            : level;
        const fn =
          effective === "debug" ? log.debug : effective === "info" ? log.info : log[effective];
        fn.call(log, args.length > 0 ? { args: args.map(loggable) } : {}, message);
      },
    },
    // Errors that are not Better Auth's own APIError are thrown to our handler, which logs them
    // safely, instead of being printed by its router with `console.error` (review N5).
    onAPIError: { throw: true },
    session: {
      additionalFields: config.cloud ? factorFields : undefined,
      expiresIn: 60 * 60 * 24 * 30,
      updateAge: 60 * 60 * 24,
    },
    verification: { storeIdentifier: "hashed" },
    emailAndPassword: {
      enabled: true,
      minPasswordLength: 10,
      requireEmailVerification: mailer.enabled,
      revokeSessionsOnPasswordReset: true,
      resetPasswordTokenExpiresIn: 60 * 60,
      // A sign-up for an address that already has an account creates nothing and gets the
      // generic answer. If that account is unverified, send a fresh confirmation link to the
      // mailbox: when the mailbox owner signs up second, after someone else took the address,
      // that link (opened without the first browser's binding) gives them the account without
      // the earlier password (review C1). Their own password is not kept anywhere.
      onExistingUserSignUp: async ({ user }) => {
        if (!mailer.enabled || user.emailVerified) return;
        const token = await createEmailVerificationToken(
          config.authSecret,
          user.email,
          undefined,
          SIGNUP_BINDING_MAX_AGE_SECONDS,
          { userId: user.id },
        );
        enqueue(user.email, () =>
          mailer.send({
            to: user.email,
            template: "verify-email",
            payload: { url: `${origin}/api/auth/verify-email?token=${token}` },
          }),
        );
      },
      sendResetPassword: async ({ user, url }) => {
        enqueue(user.email, () =>
          mailer.send({
            to: user.email,
            template: "reset-password",
            payload: { url },
          }),
        );
      },
      // Review N8: the reset link proves the mailbox as well as the confirmation link does. An
      // unverified account that resets its password is verified by it (its other sessions are
      // already gone: revokeSessionsOnPasswordReset), so a later confirmation click cannot
      // remove the password the owner just chose.
      onPasswordReset: async ({ user }) => {
        if (!mailer.enabled || user.emailVerified) return;
        await db
          .update(schema.user)
          .set({ emailVerified: true, updatedAt: new Date() })
          .where(sql`${schema.user.id} = ${user.id}`);
        await db.delete(schema.session).where(sql`${schema.session.userId} = ${user.id}`);
        // Review V5: the name and image came from whoever signed up first, as on the
        // confirmation path without the binding.
        await resetUnprovenProfile(db, user.id, user.email);
        log.info({ userId: user.id }, "address verified by a password reset; name and image reset");
        await claim();
      },
    },
    emailVerification: {
      sendOnSignUp: mailer.enabled,
      sendOnSignIn: true,
      autoSignInAfterVerification: true,
      expiresIn: SIGNUP_BINDING_MAX_AGE_SECONDS,
      // Review C1: a password set before the mailbox was proven survives only when the link
      // is opened in the browser that signed up. Runs before Better Auth sets the address
      // verified and signs the clicker in with a new session.
      beforeEmailVerification: async (user, request) => {
        const capture = linkCapture.getStore();
        if (capture) capture.verifiedEmail = user.email;
        const values = readCookies(request?.headers.get("cookie"), SIGNUP_BINDING_COOKIE);
        if (hasBinding(config.authSecret, values, user.id)) return;
        const revoked = await revokeUnprovenAccess(db, user.id, user.email);
        if (capture) capture.unprovenRemoved = true;
        log.info(
          { userId: user.id, ...revoked },
          "address verified outside the sign-up browser: earlier password, sessions, name and image removed",
        );
      },

      // The mail carries no name: whoever signed up first chose it, and it would put their text
      // into the mailbox owner's inbox (review N5). The link opens a confirmation page; only its
      // button verifies (review N4).
      sendVerificationEmail: async ({ user, url }) => {
        enqueue(user.email, () =>
          mailer.send({
            to: user.email,
            template: "verify-email",
            payload: { url: withoutCallback(url) },
          }),
        );
      },
    },
    rateLimit: {
      enabled: config.nodeEnv === "production",
      storage: "database",
      window: 10,
      max: 100,
      customRules: {
        "/sign-up/email": { window: 60, max: 5 },
        "/sign-in/magic-link": { window: 60, max: 5 },
        "/request-password-reset": { window: 60, max: 3 },
        "/send-verification-email": { window: 60, max: 3 },
        "/get-session": false,
      },
    },
    advanced: {
      cookiePrefix: "overmark",
      ipAddress: { ipAddressHeaders: [CLIENT_IP_HEADER] },
    },
    databaseHooks: {
      session: {
        create: {
          before: async (session, ctx) => {
            if (!config.cloud) return;
            // The plugin challenges /sign-in/email only. Never mint a session via a magic
            // link (including one requested before enrollment) for a protected account.
            if (ctx?.path === MAGIC_LINK_VERIFY_PATH) {
              const [owner] = await db
                .select({ enabled: schema.user.twoFactorEnabled })
                .from(schema.user)
                .where(sql`${schema.user.id}=${session.userId}`);
              if (owner?.enabled)
                throw new APIError("FORBIDDEN", {
                  message: "Sign in with a password and a second factor.",
                });
            }
            const twoFactorVerified =
              ctx?.path === "/two-factor/verify-totp" ||
              ctx?.path === "/two-factor/verify-backup-code";
            return { data: { ...session, twoFactorVerified } };
          },
        },
      },
      user: {
        create: {
          before: async (user, ctx) => {
            if (!(await signupAllowed(db, config, user.email, ctx?.headers))) {
              throw signupClosedError();
            }
          },
          after: async (user, ctx) => {
            const capture = signupCapture.getStore();
            if (capture && ctx?.path === "/sign-up/email") capture.userId = user.id;
            await claim();
          },
        },
        // Every way an address becomes verified (link, magic link) updates the user row.
        update: {
          after: async (user, ctx) => {
            // Review V5: a magic link for an unverified account goes through Better Auth's
            // `revokeUnprovenAccountAccess`, which deletes the earlier password and sessions and
            // then sets `emailVerified` here. That is the only user update on this path, so the
            // name and image chosen at sign-up are reset like on the confirmation path.
            if (ctx?.path === MAGIC_LINK_VERIFY_PATH && user.emailVerified) {
              await resetUnprovenProfile(db, user.id, user.email);
              log.info(
                { userId: user.id },
                "address verified by a magic link; name and image reset",
              );
            }
            if (user.emailVerified) await claim();
          },
        },
      },
      account: {
        delete: {
          after: async (account, ctx) => {
            // Only `revokeUnprovenAccountAccess` deletes accounts on the magic-link path; the
            // page says so (review V5).
            const capture = linkCapture.getStore();
            if (
              capture &&
              ctx?.path === MAGIC_LINK_VERIFY_PATH &&
              account.providerId === "credential"
            ) {
              capture.passwordRemoved = true;
            }
          },
        },
      },
    },
    plugins: authPlugins({
      cloud: config.cloud,
      sendMagicLink: async ({ email, url, token }) => {
        const scope = grantScope.getStore();
        if (scope?.grant) {
          scope.token = token;
          return;
        }
        if (!mailer.enabled || suppressMagicMail.getStore()) return;
        // Send nothing to an address that has no account and could not sign up anyway.
        const [existing] = await db
          .select({ id: schema.user.id })
          .from(schema.user)
          .where(eqLower(email));
        if (!existing && !(await signupAllowed(db, config, email, null))) return;
        enqueue(
          email,
          () =>
            mailer.send({
              to: email,
              template: "magic-link",
              payload: { url, expiresInMinutes: MAGIC_LINK_EXPIRES_IN_SECONDS / 60 },
            }),
          existing ? "magicSignInAddress" : "accountEmailAddress",
        );
      },
    }),
  });
}

export type Auth = ReturnType<typeof createAuth>;

/** Better Auth's error for a request over a rate limit (`code: "RATE_LIMITED"`, HTTP 429). */
function isRateLimited(arg: unknown): boolean {
  if (!arg || typeof arg !== "object") return false;
  const e = arg as { body?: { code?: unknown }; statusCode?: unknown; status?: unknown };
  return (
    e.body?.code === "RATE_LIMITED" || e.statusCode === 429 || e.status === "TOO_MANY_REQUESTS"
  );
}

/** Better Auth's error for a key that is wrong, expired or deleted (HTTP 401). */
function isRejectedKey(arg: unknown): boolean {
  if (!arg || typeof arg !== "object") return false;
  const e = arg as { statusCode?: unknown; status?: unknown };
  return e.statusCode === 401 || e.status === "UNAUTHORIZED";
}

/** An argument of Better Auth's logger as it may appear in our log (review N5). */
function loggable(arg: unknown): unknown {
  if (arg instanceof Error) {
    const { stack: _stack, ...rest } = safeError(arg);
    return rest;
  }
  if (arg && typeof arg === "object") return { type: "object" };
  return typeof arg === "string" ? arg.slice(0, 200) : arg;
}

/**
 * The verification URL without `callbackURL`: the confirmation page posts back to the same
 * path and shows the result itself.
 */
function withoutCallback(url: string): string {
  const u = new URL(url);
  u.searchParams.delete("callbackURL");
  return u.toString();
}

export function eqLower(email: string) {
  return sql`lower(${schema.user.email}) = lower(${email})`;
}
