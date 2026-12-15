import { createHmac } from "node:crypto";
import { existsSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { z } from "zod";
import pkg from "../package.json" with { type: "json" };
import { isCidr, type WebhookPolicy } from "./webhooks/ssrf";

// The only module that reads process.env. Everything else takes the typed `Config`.

const LOG_LEVELS = ["fatal", "error", "warn", "info", "debug", "trace", "silent"] as const;

// What breaks without each variable; used in the startup error so the fix is obvious.
const CONSEQUENCES: Record<string, string> = {
  DATABASE_URL: "Overmark stores everything in Postgres and cannot start without it",
  AUTH_SECRET: "sessions and tokens cannot be signed, so nobody could sign in",
  PUBLIC_URL: "links in the dashboard, invites and the widget embed snippet would point nowhere",
  PORT: "the server does not know which port to listen on",
  NODE_ENV: "the server cannot tell production from development",
  LOG_LEVEL: "logging cannot be configured",
  INSTANCE_ADMIN_EMAIL:
    "without it the first account to sign up becomes the instance admin; on the cloud that must be a named staff account. With it, only that address can claim the role, but only with SMTP is the address proven: without SMTP whoever signs up first with it becomes the admin",
  TRUSTED_PROXY_HOPS:
    "client addresses for rate limiting and the audit log cannot be read from X-Forwarded-For",
  OVERMARK_CLOUD: "the server cannot tell the hosted cloud from a self-hosted instance",
  OVERMARK_BILLING: "plan limits cannot be switched on or off",
  OVERMARK_TERMS_UPDATED:
    'checkout consent records which terms were shown by their "Last updated" date, written as YYYY-MM-DD',
  SMTP_HOST:
    "without it all email is off: invites give a link to copy, accounts stay unverified, and there is no password reset or magic link",
  SMTP_PORT: "the mail server cannot be reached",
  SMTP_SECURE: "the server cannot tell whether to use TLS from the start or STARTTLS",
  SMTP_USER: "the mail server cannot be authenticated against",
  SMTP_PASSWORD: "the mail server cannot be authenticated against",
  SMTP_FROM: "emails need a sender address the mail server accepts",
  OVERMARK_MAIL_CAPTURE_DIR:
    "it writes every email to a folder instead of sending it, for local runs and browser tests only",
  STORAGE_DRIVER: "the server cannot tell where to keep screenshot files",
  STORAGE_DIR: "screenshot files cannot be written to disk",
  S3_BUCKET: "screenshots cannot be stored in S3",
  S3_REGION: "requests to the S3 bucket cannot be signed",
  S3_ENDPOINT: "the S3-compatible storage cannot be reached",
  S3_ACCESS_KEY_ID: "requests to the S3 bucket cannot be signed",
  S3_SECRET_ACCESS_KEY: "requests to the S3 bucket cannot be signed",
  S3_SESSION_TOKEN: "temporary S3 credentials cannot be used",
  S3_FORCE_PATH_STYLE: "the server cannot tell how to address the bucket (MinIO needs path style)",
  S3_PREFIX: "screenshot files cannot be kept under a folder of the bucket",
  NOTIFY_DIGEST_SECONDS:
    "notification emails cannot be batched: it is how long a person's updates are collected before one email goes out",
  WEBHOOK_ALLOWED_HOSTS:
    "webhooks cannot reach services on your own network; list host names and CIDRs like n8n,10.0.5.0/24",
  OVERMARK_RATE_LIMIT_SCALE:
    "it multiplies every built-in rate limit, for the widget's demo harness and browser tests only",
};

const emptyToUndefined = (value: unknown) =>
  typeof value === "string" && value.trim() === "" ? undefined : value;

/** Message for a required string: "is not set" when missing, otherwise "is invalid". */
const required = (hint: string) => ({
  error: (issue: { input?: unknown }) =>
    issue.input === undefined ? `is not set (${hint})` : `is invalid (${hint})`,
});

function parseBoolean(value: unknown): unknown {
  const v = emptyToUndefined(value);
  if (typeof v !== "string") return v;
  const lower = v.trim().toLowerCase();
  if (["true", "1", "yes"].includes(lower)) return true;
  if (["false", "0", "no"].includes(lower)) return false;
  return v;
}

/** "true" or "false" (also 1/0, yes/no); unset means false. */
const booleanFlag = () =>
  z.preprocess(parseBoolean, z.boolean({ message: "must be true or false" }).default(false));

/** Like `booleanFlag`, but unset stays undefined so a default can depend on other values. */
const optionalBooleanFlag = () =>
  z.preprocess(parseBoolean, z.boolean({ message: "must be true or false" }).optional());

const optionalString = () => z.preprocess(emptyToUndefined, z.string().optional());

function ledgerKey(value: string) {
  if (/^[a-f0-9]+$/i.test(value)) return value.length % 2 === 0 ? Buffer.from(value, "hex") : null;
  const bytes = Buffer.from(value, "base64");
  return bytes.toString("base64") === value ? bytes : null;
}

const envSchema = z
  .object({
    DATABASE_URL: z.preprocess(
      emptyToUndefined,
      z
        .string(required("expected postgres://user:password@host:5432/db"))
        .refine((value) => /^postgres(ql)?:\/\/[^/]+/.test(value) && URL.canParse(value), {
          message: "must be a postgres:// or postgresql:// connection URL",
        }),
    ),
    AUTH_SECRET: z.preprocess(
      emptyToUndefined,
      z.string(required("generate one with: openssl rand -base64 48")).min(32, {
        message: "must be at least 32 characters (generate one with: openssl rand -base64 48)",
      }),
    ),
    OVERMARK_TERMS_URL: z.preprocess(emptyToUndefined, z.url({ protocol: /^https$/ }).optional()),
    OVERMARK_PRIVACY_URL: z.preprocess(emptyToUndefined, z.url({ protocol: /^https$/ }).optional()),
    OVERMARK_TERMS_UPDATED: z.preprocess(emptyToUndefined, z.iso.date().optional()),
    PUBLIC_URL: z.preprocess(
      emptyToUndefined,
      z
        .string(required("the URL people use to reach Overmark, e.g. https://feedback.example.com"))
        .transform((value, ctx) => {
          if (!URL.canParse(value)) {
            ctx.addIssue({
              code: "custom",
              message: "must be a full URL like https://feedback.example.com",
            });
            return z.NEVER;
          }
          const url = new URL(value);
          if (url.protocol !== "http:" && url.protocol !== "https:") {
            ctx.addIssue({ code: "custom", message: "must start with http:// or https://" });
            return z.NEVER;
          }
          if (url.search || url.hash) {
            ctx.addIssue({
              code: "custom",
              message: "must not contain a query string or #fragment",
            });
            return z.NEVER;
          }
          return `${url.origin}${url.pathname}`.replace(/\/+$/, "");
        }),
    ),
    PORT: z.preprocess(
      emptyToUndefined,
      z.coerce
        .number({ message: "must be a number between 1 and 65535" })
        .int({ message: "must be a whole number between 1 and 65535" })
        .min(1, { message: "must be between 1 and 65535" })
        .max(65535, { message: "must be between 1 and 65535" })
        .default(3000),
    ),
    NODE_ENV: z.preprocess(
      emptyToUndefined,
      z
        .enum(["production", "development", "test"], {
          message: "must be one of production, development, test",
        })
        .default("production"),
    ),
    LOG_LEVEL: z.preprocess(
      emptyToUndefined,
      z.enum(LOG_LEVELS, { message: `must be one of ${LOG_LEVELS.join(", ")}` }).default("info"),
    ),
    INSTANCE_ADMIN_EMAIL: z.preprocess(
      emptyToUndefined,
      z
        .email({ message: "must be an email address, e.g. you@example.com" })
        .transform((value) => value.toLowerCase())
        .optional(),
    ),
    TRUSTED_PROXY_HOPS: z.preprocess(
      emptyToUndefined,
      z.coerce
        .number({ message: "must be a whole number of 0 or more" })
        .int({ message: "must be a whole number of 0 or more" })
        .min(0, { message: "must be a whole number of 0 or more" })
        .max(10, { message: "must be at most 10" })
        .default(1),
    ),
    OVERMARK_CLOUD: booleanFlag(),
    OVERMARK_TRIAL_LEDGER_KEY: optionalString().transform((value) =>
      value ? ledgerKey(value) : null,
    ),
    POLAR_ENV: z.preprocess(emptyToUndefined, z.enum(["sandbox", "production"]).optional()),
    POLAR_ACCESS_TOKEN: optionalString(),
    POLAR_WEBHOOK_SECRET: optionalString(),
    POLAR_PRODUCT_STUDIO_MONTH: optionalString(),
    POLAR_PRODUCT_STUDIO_YEAR: optionalString(),
    POLAR_PRODUCT_AGENCY_MONTH: optionalString(),
    POLAR_PRODUCT_AGENCY_YEAR: optionalString(),
    OVERMARK_BILLING: booleanFlag(),
    SMTP_HOST: z.preprocess(emptyToUndefined, z.string().trim().optional()),
    SMTP_PORT: z.preprocess(
      emptyToUndefined,
      z.coerce
        .number({ message: "must be a number between 1 and 65535" })
        .int({ message: "must be a whole number between 1 and 65535" })
        .min(1, { message: "must be between 1 and 65535" })
        .max(65535, { message: "must be between 1 and 65535" })
        .default(587),
    ),
    SMTP_SECURE: optionalBooleanFlag(),
    SMTP_USER: optionalString(),
    SMTP_PASSWORD: optionalString(),
    SMTP_FROM: z.preprocess(
      emptyToUndefined,
      z
        .email({
          message:
            "must be a bare address like overmark@example.com (the display name is the brand name)",
        })
        .optional(),
    ),
    // Notification digests (notifications design §2.1): seconds from a person's first update
    // to their email; 0 sends at the next tick (tests, demo).
    NOTIFY_DIGEST_SECONDS: z.preprocess(
      emptyToUndefined,
      z.coerce
        .number({ message: "must be a whole number of seconds between 0 and 3600" })
        .int({ message: "must be a whole number of seconds between 0 and 3600" })
        .min(0, { message: "must be between 0 and 3600" })
        .max(3600, { message: "must be between 0 and 3600" })
        .default(300),
    ),
    // Demo harness and browser tests only (widget design §4.6); refused in production below.
    OVERMARK_RATE_LIMIT_SCALE: z.preprocess(
      emptyToUndefined,
      z.coerce
        .number({ message: "must be a number of 1 or more" })
        .min(1, { message: "must be a number of 1 or more" })
        .max(1_000_000, { message: "must be at most 1000000" })
        .default(1),
    ),
    // Local runs and browser tests only (dashboard design SA11); refused in production below.
    OVERMARK_MAIL_CAPTURE_DIR: z.preprocess(
      emptyToUndefined,
      z
        .string()
        .refine((value) => isAbsolute(value), { message: "must be an absolute path" })
        .optional(),
    ),
    // Storage for screenshots (screenshots design §1.5).
    STORAGE_DRIVER: z.preprocess(
      emptyToUndefined,
      z.enum(["local", "s3", "off"], { message: "must be one of local, s3, off" }).optional(),
    ),
    STORAGE_DIR: z.preprocess(
      emptyToUndefined,
      z
        .string()
        .refine((value) => isAbsolute(value), { message: "must be an absolute path" })
        .optional(),
    ),
    S3_BUCKET: z.preprocess(
      emptyToUndefined,
      z
        .string()
        .refine((v) => v.length >= 3 && v.length <= 63 && /^[a-z0-9][a-z0-9.-]+[a-z0-9]$/.test(v), {
          message: "must be a bucket name of 3 to 63 lower-case letters, digits, dots and hyphens",
        })
        .optional(),
    ),
    S3_REGION: z.preprocess(
      emptyToUndefined,
      z
        .string()
        .regex(/^[a-z0-9-]{2,32}$/, {
          message: "must be a region like eu-central-1, or auto for R2",
        })
        .optional(),
    ),
    S3_ENDPOINT: z.preprocess(
      emptyToUndefined,
      z
        .string()
        .transform((value, ctx) => {
          const endpoint = parseEndpoint(value);
          if (!endpoint) {
            ctx.addIssue({
              code: "custom",
              message: "must be a URL like https://<account>.r2.cloudflarestorage.com",
            });
            return z.NEVER;
          }
          return endpoint;
        })
        .optional(),
    ),
    S3_ACCESS_KEY_ID: optionalString(),
    S3_SECRET_ACCESS_KEY: optionalString(),
    S3_SESSION_TOKEN: optionalString(),
    S3_FORCE_PATH_STYLE: booleanFlag(),
    S3_PREFIX: z.preprocess(
      emptyToUndefined,
      z
        .string()
        .regex(/^([A-Za-z0-9_-]+\/){1,4}$/, {
          message: "must be one to four folder names, each followed by /",
        })
        .optional(),
    ),
    // Private hosts webhooks may reach (MCP and webhooks design §3.5): instance level only.
    WEBHOOK_ALLOWED_HOSTS: z.preprocess(
      emptyToUndefined,
      z
        .string()
        .transform((value, ctx) => {
          const names: string[] = [];
          const cidrs: string[] = [];
          for (const raw of value.split(",")) {
            const entry = raw.trim().toLowerCase();
            if (entry === "") continue;
            if (entry.includes("/")) {
              if (!isCidr(entry)) {
                ctx.addIssue({ code: "custom", message: `has an invalid CIDR "${entry}"` });
                return z.NEVER;
              }
              cidrs.push(entry);
            } else if (/^[a-z0-9.:_-]+$/.test(entry) && !entry.includes("..")) {
              names.push(entry.replace(/^\[|\]$/g, "").replace(/\.$/, ""));
            } else {
              ctx.addIssue({ code: "custom", message: `has an invalid host name "${entry}"` });
              return z.NEVER;
            }
          }
          return { names, cidrs };
        })
        .optional(),
    ),
    // Set by the Docker image from its VERSION build arg; not meant to be set by hand.
    OVERMARK_BUILD_VERSION: z.preprocess(emptyToUndefined, z.string().optional()),
  })
  .superRefine((env, ctx) => {
    if (env.OVERMARK_CLOUD && !env.INSTANCE_ADMIN_EMAIL) {
      ctx.addIssue({
        code: "custom",
        path: ["INSTANCE_ADMIN_EMAIL"],
        message: "is required when OVERMARK_CLOUD=true",
      });
    }
    if (env.OVERMARK_BILLING && !env.OVERMARK_CLOUD) {
      ctx.addIssue({
        code: "custom",
        path: ["OVERMARK_BILLING"],
        message: "can only be true when OVERMARK_CLOUD=true",
      });
    }
    if (env.OVERMARK_CLOUD && (env.OVERMARK_TRIAL_LEDGER_KEY?.length ?? 0) < 32)
      ctx.addIssue({
        code: "custom",
        path: ["OVERMARK_TRIAL_LEDGER_KEY"],
        message:
          "requires at least 32 random bytes as hex or base64 when OVERMARK_CLOUD=true (openssl rand -hex 32)",
      });
    if (env.OVERMARK_CLOUD && !env.SMTP_HOST)
      ctx.addIssue({
        code: "custom",
        path: ["SMTP_HOST"],
        message: "is required when OVERMARK_CLOUD=true",
      });
    if (env.OVERMARK_CLOUD && env.OVERMARK_BILLING) {
      const products = new Set<string>();
      for (const name of [
        "POLAR_ENV",
        "POLAR_ACCESS_TOKEN",
        "POLAR_WEBHOOK_SECRET",
        "POLAR_PRODUCT_STUDIO_MONTH",
        "POLAR_PRODUCT_STUDIO_YEAR",
        "POLAR_PRODUCT_AGENCY_MONTH",
        "POLAR_PRODUCT_AGENCY_YEAR",
        "OVERMARK_TERMS_UPDATED",
      ] as const) {
        const value = env[name];
        if (!value)
          ctx.addIssue({
            code: "custom",
            path: [name],
            message: "is required when OVERMARK_BILLING=true",
          });
        else if (name.startsWith("POLAR_PRODUCT_")) {
          if (!z.uuid().safeParse(value).success || products.has(value))
            ctx.addIssue({
              code: "custom",
              path: [name],
              message: "must be a distinct Polar product UUID",
            });
          products.add(value);
        }
      }
    }
    if (env.SMTP_HOST && !env.SMTP_FROM) {
      ctx.addIssue({
        code: "custom",
        path: ["SMTP_FROM"],
        message: "is required when SMTP_HOST is set",
      });
    }
    if (env.OVERMARK_RATE_LIMIT_SCALE !== 1 && env.NODE_ENV === "production") {
      ctx.addIssue({
        code: "custom",
        path: ["OVERMARK_RATE_LIMIT_SCALE"],
        message: "must not be set when NODE_ENV=production (it is for local testing only)",
      });
    }
    if (env.OVERMARK_MAIL_CAPTURE_DIR && env.NODE_ENV === "production") {
      ctx.addIssue({
        code: "custom",
        path: ["OVERMARK_MAIL_CAPTURE_DIR"],
        message: "must not be set when NODE_ENV=production (it is for local testing only)",
      });
    }
    if (env.OVERMARK_MAIL_CAPTURE_DIR && env.SMTP_HOST) {
      ctx.addIssue({
        code: "custom",
        path: ["OVERMARK_MAIL_CAPTURE_DIR"],
        message: "must not be set together with SMTP_HOST (mail is either sent or captured)",
      });
    }
    const driver = storageDriverOf(env);
    if (driver === "s3") {
      for (const name of ["S3_BUCKET", "S3_ACCESS_KEY_ID", "S3_SECRET_ACCESS_KEY"] as const) {
        if (!env[name]) {
          ctx.addIssue({
            code: "custom",
            path: [name],
            message: "is required when STORAGE_DRIVER=s3",
          });
        }
      }
      if (
        env.S3_ENDPOINT?.startsWith("http:") &&
        env.NODE_ENV === "production" &&
        !isPrivateHost(new URL(env.S3_ENDPOINT).hostname)
      ) {
        ctx.addIssue({
          code: "custom",
          path: ["S3_ENDPOINT"],
          message: "must use https in production (http only for a loopback or private address)",
        });
      }
    } else {
      for (const name of S3_VARIABLES) {
        if (env[name] !== undefined && env[name] !== false) {
          ctx.addIssue({
            code: "custom",
            path: [name],
            message: `is set but STORAGE_DRIVER=${driver}; remove one`,
          });
        }
      }
    }
    if (env.SMTP_PASSWORD && !env.SMTP_USER) {
      ctx.addIssue({
        code: "custom",
        path: ["SMTP_USER"],
        message: "is required when SMTP_PASSWORD is set",
      });
    }
  });

const S3_VARIABLES = [
  "S3_BUCKET",
  "S3_REGION",
  "S3_ENDPOINT",
  "S3_ACCESS_KEY_ID",
  "S3_SECRET_ACCESS_KEY",
  "S3_SESSION_TOKEN",
  "S3_FORCE_PATH_STYLE",
  "S3_PREFIX",
] as const;

/** Unset: `s3` when a bucket is named, else `local`. */
function storageDriverOf(env: {
  STORAGE_DRIVER?: "local" | "s3" | "off";
  S3_BUCKET?: string;
}): "local" | "s3" | "off" {
  return env.STORAGE_DRIVER ?? (env.S3_BUCKET ? "s3" : "local");
}

/** `http(s)://host[:port]` with nothing else, normalised without a trailing slash; else null. */
function parseEndpoint(value: string): string | null {
  if (!URL.canParse(value)) return null;
  const url = new URL(value);
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (url.username || url.password || url.search || url.hash) return null;
  if (url.pathname !== "/" && url.pathname !== "") return null;
  if (!/^[a-z][a-z0-9+.-]*:\/\/[^/?#]+\/?$/i.test(value)) return null;
  return url.origin;
}

/** Loopback, private (RFC 1918, ULA, link-local) or a single-label/`.local`/`.internal` name. */
export function isPrivateHost(hostname: string): boolean {
  const h = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (h === "localhost" || h.endsWith(".localhost") || h === "::1") return true;
  if (!h.includes(".") && !h.includes(":")) return true; // a compose service name
  if (h.endsWith(".local") || h.endsWith(".internal")) return true;
  const v4 = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(h);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    return (
      a === 127 ||
      a === 10 ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 169 && b === 254)
    );
  }
  return /^f[cd][0-9a-f]{2}:/.test(h) || /^fe[89ab][0-9a-f]:/.test(h);
}

export type StorageConfig =
  | { driver: "local"; dir: string }
  | {
      driver: "s3";
      bucket: string;
      region: string;
      endpoint: string | null;
      accessKeyId: string;
      secretAccessKey: string;
      sessionToken: string | null;
      forcePathStyle: boolean;
      prefix: string;
    }
  | { driver: "off" };

export interface SmtpConfig {
  host: string;
  port: number;
  /** TLS from the first byte (port 465); false means STARTTLS when the server offers it. */
  secure: boolean;
  user: string | null;
  password: string | null;
  /** Bare address; the display name is the brand name of each email. */
  from: string;
}

/** Pass the digest function, not the secret, to every path that can initialize a trial. */
export interface BillingContext {
  trialDigest(normalizedEmail: string): string;
}
export interface PolarConfig extends BillingContext {
  env: "sandbox" | "production";
  token: string;
  secret: string;
  products: Record<"studio" | "agency", Record<"month" | "year", string>>;
}
export interface Config {
  databaseUrl: string;
  authSecret: string;
  /** Normalised: origin plus optional path, never a trailing slash. */
  publicUrl: string;
  legal?: { terms: string | null; privacy: string | null };
  /** The terms' "Last updated" date (YYYY-MM-DD), stored with each checkout consent. */
  termsUpdated: string | null;
  port: number;
  nodeEnv: "production" | "development" | "test";
  logLevel: (typeof LOG_LEVELS)[number];
  /** Reported by /api/health and the startup log: the image's version, else package.json's. */
  version: string;
  /** Lower-case. When set, only this address can become the instance admin. */
  instanceAdminEmail: string | null;
  /** Proxies in front of the server that append to X-Forwarded-For; 0 = exposed directly. */
  trustedProxyHops: number;
  /** The hosted cloud: open sign-up by default, named instance admin required. */
  cloud: boolean;
  polar?: PolarConfig;
  billing: false | BillingContext;
  /** Null when SMTP_HOST is unset: every email feature is off. */
  smtp: SmtpConfig | null;
  /** Seconds a notification digest collects updates before it is sent (§2.1); 0–3600. */
  notifyDigestSeconds: number;
  /** Multiplies every built-in rate limit; 1 except in the demo harness (never in production). */
  rateLimitScale: number;
  /**
   * Local runs and browser tests: email is on, but each message is written to this folder
   * instead of being sent (never in production, never with SMTP).
   */
  mailCaptureDir: string | null;
  /** Where screenshot files live (screenshots design §1.5). */
  storage: StorageConfig;
  /** Where webhooks may be sent: https only in production, plus `WEBHOOK_ALLOWED_HOSTS`. */
  webhooks: WebhookPolicy;
}

export type ParseEnvResult = { ok: true; config: Config } | { ok: false; errors: string[] };

export function parseEnv(
  env: Record<string, string | undefined>,
  cwd: string = process.cwd(),
): ParseEnvResult {
  const result = envSchema.safeParse(env);
  if (!result.success) {
    const errors = result.error.issues.map((issue) => {
      const name = String(issue.path[0] ?? "environment");
      const consequence = CONSEQUENCES[name];
      return `${name} ${issue.message}${consequence ? `: ${consequence}.` : "."}`;
    });
    return { ok: false, errors };
  }
  const e = result.data;
  if (!e.OVERMARK_BILLING) {
    const errors = Object.keys(env)
      .filter((k) => k.startsWith("POLAR_") && env[k]?.trim())
      .map((k) => `${k} requires OVERMARK_BILLING=true.`);
    if (errors.length) return { ok: false, errors };
  }
  const key = e.OVERMARK_TRIAL_LEDGER_KEY;
  const billing =
    e.OVERMARK_BILLING && key
      ? {
          trialDigest: (email: string) => createHmac("sha256", key).update(email).digest("hex"),
        }
      : false;
  return {
    ok: true,
    config: {
      databaseUrl: e.DATABASE_URL,
      authSecret: e.AUTH_SECRET,
      publicUrl: e.PUBLIC_URL,
      ...(e.OVERMARK_TERMS_URL || e.OVERMARK_PRIVACY_URL
        ? {
            legal: { terms: e.OVERMARK_TERMS_URL ?? null, privacy: e.OVERMARK_PRIVACY_URL ?? null },
          }
        : {}),
      termsUpdated: e.OVERMARK_TERMS_UPDATED ?? null,
      port: e.PORT,
      nodeEnv: e.NODE_ENV,
      logLevel: e.LOG_LEVEL,
      version: e.OVERMARK_BUILD_VERSION ?? pkg.version,
      instanceAdminEmail: e.INSTANCE_ADMIN_EMAIL ?? null,
      trustedProxyHops: e.TRUSTED_PROXY_HOPS,
      cloud: e.OVERMARK_CLOUD,
      billing,
      ...(billing
        ? {
            polar: {
              ...billing,
              env: e.POLAR_ENV as PolarConfig["env"],
              token: e.POLAR_ACCESS_TOKEN as string,
              secret: e.POLAR_WEBHOOK_SECRET as string,
              products: {
                studio: {
                  month: e.POLAR_PRODUCT_STUDIO_MONTH as string,
                  year: e.POLAR_PRODUCT_STUDIO_YEAR as string,
                },
                agency: {
                  month: e.POLAR_PRODUCT_AGENCY_MONTH as string,
                  year: e.POLAR_PRODUCT_AGENCY_YEAR as string,
                },
              },
            },
          }
        : {}),
      smtp:
        e.SMTP_HOST && e.SMTP_FROM
          ? {
              host: e.SMTP_HOST,
              port: e.SMTP_PORT,
              secure: e.SMTP_SECURE ?? e.SMTP_PORT === 465,
              user: e.SMTP_USER ?? null,
              password: e.SMTP_PASSWORD ?? null,
              from: e.SMTP_FROM,
            }
          : null,
      notifyDigestSeconds: e.NOTIFY_DIGEST_SECONDS,
      rateLimitScale: e.OVERMARK_RATE_LIMIT_SCALE,
      mailCaptureDir: e.OVERMARK_MAIL_CAPTURE_DIR ?? null,
      storage: storageConfig(e, cwd),
      webhooks: {
        production: e.NODE_ENV === "production",
        allowedHosts: e.WEBHOOK_ALLOWED_HOSTS ?? { names: [], cidrs: [] },
      },
    },
  };
}

function storageConfig(e: z.output<typeof envSchema>, cwd: string): StorageConfig {
  const driver = storageDriverOf(e);
  if (driver === "off") return { driver: "off" };
  if (driver === "local") {
    // The image sets STORAGE_DIR=/data; elsewhere a folder of the working directory.
    return { driver: "local", dir: e.STORAGE_DIR ?? join(cwd, ".data", "storage") };
  }
  return {
    driver: "s3",
    bucket: e.S3_BUCKET as string,
    region: e.S3_REGION ?? "us-east-1",
    endpoint: e.S3_ENDPOINT ?? null,
    accessKeyId: e.S3_ACCESS_KEY_ID as string,
    secretAccessKey: e.S3_SECRET_ACCESS_KEY as string,
    sessionToken: e.S3_SESSION_TOKEN ?? null,
    forcePathStyle: e.S3_FORCE_PATH_STYLE,
    prefix: e.S3_PREFIX ?? "",
  };
}

/**
 * Reads `.env` from the working directory if there is one (real environment variables win),
 * validates, and exits with one line per problem if anything is wrong.
 */
export function loadConfig(): Config {
  if (existsSync(".env")) process.loadEnvFile(".env");
  const result = parseEnv(process.env);
  if (result.ok) return result.config;
  console.error("Overmark cannot start, the environment is not configured correctly:");
  for (const error of result.errors) console.error(`  - ${error}`);
  console.error("See .env.example for every supported variable.");
  process.exit(1);
}
