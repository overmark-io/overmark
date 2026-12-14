import type { Db } from "@overmark/db";
import { ApiError, ID_PATTERN } from "@overmark/shared";
import type { Context, MiddlewareHandler } from "hono";
import type { z } from "zod";
import { type ResolvedActor, resolveActor } from "../auth/actor";
import { type Auth, trustedOrigins } from "../auth/auth";
import type { Config } from "../config";
import type { RequestActor } from "../permissions/authorize";
import type { LoadedProject } from "../services/access";
import { clientIp } from "./client-ip";
import { isClientClosed } from "./errors";
import type { WidgetOrigin } from "./widget-cors";

// Request plumbing for /api/v1 (design §8.4): who is asking (resolved once per request),
// the CSRF rule for cookie-authenticated writes, JSON bodies, and CORS for /invites/*.

export type V1Env = {
  Variables: {
    resolved?: ResolvedActor;
    bodyRead?: true;
    /**
     * Set by the widget router (`/w/*`) before anything else: the actor comes from the bearer
     * only, never from a cookie, and API keys are refused (comments design §8.2).
     */
    bearerOnly?: true;
    /** The widget's project, loaded by public key in `widgetCors`. */
    widgetProject?: LoadedProject;
    /** What `widgetCors` decided about the request's `Origin`. */
    widgetOrigin?: WidgetOrigin;
  };
};

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * Review N2: a write is authorized only after its whole body has arrived and passed its
 * schema. Otherwise a request whose headers arrive before a removal and whose body arrives
 * after it would be authorized with the roles from before. `write()` is the only way a write
 * route gets its actor; `who()` refuses to run for a write whose body has not been read.
 */
export class BodyOrderError extends Error {
  constructor(method: string, path: string) {
    super(`${method} ${path}: resolve the actor with write(), after the body, not with who()`);
    this.name = "BodyOrderError";
  }
}

export interface Who extends RequestActor {
  resolved: ResolvedActor;
}

/**
 * Resolves the request's actor once and caches it on the context. A cookie-authenticated
 * write must carry an `Origin` equal to the instance's own (403 `csrf`); bearer, API-key and
 * guest requests are exempt because browsers never attach those on their own. With
 * `bearerOnly` (the widget API) the cookie header is ignored entirely, so the CSRF branch never
 * runs, and an API key is 403.
 */
export async function who(
  c: Context<V1Env>,
  deps: {
    auth: Auth;
    db: Db;
    config: Pick<Config, "publicUrl" | "nodeEnv" | "trustedProxyHops" | "cloud">;
  },
): Promise<Who> {
  if (!SAFE_METHODS.has(c.req.method) && !c.get("bodyRead")) {
    throw new BodyOrderError(c.req.method, c.req.path);
  }
  let resolved = c.get("resolved");
  if (!resolved) {
    const bearerOnly = c.get("bearerOnly") === true;
    const headers = bearerOnly ? withoutCookie(c.req.raw.headers) : c.req.raw.headers;
    // Widget tokens (`omw_`) only where the cookie is ignored: the widget API (design §4.6).
    resolved = await resolveActor(deps, headers, bearerOnly ? { widget: true } : {});
    if (bearerOnly && resolved.actor.type === "api_key") {
      throw new ApiError("forbidden", "API keys cannot use the widget API.");
    }
    if (resolved.authMethod === "cookie" && !SAFE_METHODS.has(c.req.method)) {
      const origin = c.req.header("origin");
      if (!origin || !trustedOrigins(deps.config).includes(origin)) {
        throw new ApiError("csrf", "Cross-site request refused: missing or foreign Origin.");
      }
    }
    c.set("resolved", resolved);
  }
  return {
    resolved,
    actor: resolved.actor,
    label: resolved.label,
    ip: clientIp(c, deps.config.trustedProxyHops),
  };
}

function withoutCookie(headers: Headers): Headers {
  const copy = new Headers(headers);
  copy.delete("cookie");
  return copy;
}

/**
 * A path parameter that names a row: anything outside the id alphabet cannot exist, so it is
 * 404 before it reaches a query (a NUL byte would otherwise make Postgres fail with a 500).
 */
export function pathId(c: Context, name: string): string {
  const value = c.req.param(name);
  if (!value || !ID_PATTERN.test(value)) throw new ApiError("not_found", "Not found.");
  return value;
}

/**
 * The entry point of every write route: reads the whole body and validates it with `schema`
 * (null for a route that takes none), then resolves the actor and applies the CSRF rule.
 * Authorization therefore always sees the roles of the moment the request was complete.
 */
export async function write<S extends z.ZodType>(
  c: Context<V1Env>,
  deps: Parameters<typeof who>[1],
  schema: S,
): Promise<{ w: Who; body: z.output<S> }>;
export async function write(
  c: Context<V1Env>,
  deps: Parameters<typeof who>[1],
  schema: null,
): Promise<{ w: Who; body: undefined }>;
export async function write(
  c: Context<V1Env>,
  deps: Parameters<typeof who>[1],
  schema: z.ZodType | null,
): Promise<{ w: Who; body: unknown }> {
  const body = schema === null ? await drainBody(c) : await jsonBody(c, schema);
  c.set("bodyRead", true);
  return { w: await who(c, deps), body };
}

/**
 * The body-first twin of `write()` for raw uploads (screenshots design §3.3 step 3): the
 * `Content-Type` (parameters ignored) must be one of `types` (else 415), the whole body is read
 * and must be at most `maxBytes` (else 413), and only then is the actor resolved.
 */
export async function writeBytes<T extends string>(
  c: Context<V1Env>,
  deps: Parameters<typeof who>[1],
  options: { types: readonly T[]; maxBytes: number },
): Promise<{ w: Who; bytes: Uint8Array; type: T }> {
  const type = (c.req.header("content-type") ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
  if (!(options.types as readonly string[]).includes(type)) {
    throw new ApiError(
      "unsupported_media_type",
      `Send the image as ${options.types.join(", ")} with a matching Content-Type.`,
    );
  }
  const bytes = new Uint8Array(await c.req.arrayBuffer());
  if (bytes.length > options.maxBytes) {
    throw new ApiError(
      "payload_too_large",
      `Uploads are limited to ${options.maxBytes / 1024 / 1024} MiB.`,
    );
  }
  c.set("bodyRead", true);
  return { w: await who(c, deps), bytes, type: type as T };
}

/** Reads (and discards) any body of a route that takes none, so it has fully arrived. */
async function drainBody(c: Context): Promise<undefined> {
  if (c.req.raw.body) await c.req.arrayBuffer();
  return undefined;
}

/** Parses a JSON body with `schema`; anything else is 400 `validation`. */
export async function jsonBody<S extends z.ZodType>(c: Context, schema: S): Promise<z.output<S>> {
  const type = c.req.header("content-type") ?? "";
  if (!/^application\/json\b/i.test(type)) {
    throw new ApiError("validation", "Send a JSON body with Content-Type: application/json.");
  }
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch (error) {
    // Review V10: the client went away mid-body; that is not a bad body.
    if (isClientClosed(error, c.req.raw)) throw error;
    throw new ApiError("validation", "The body is not valid JSON.");
  }
  const result = schema.safeParse(raw);
  if (!result.success) {
    throw new ApiError("validation", "Invalid request body.", { issues: result.error.issues });
  }
  return result.data;
}

export function parseQuery<S extends z.ZodType>(c: Context, schema: S): z.output<S> {
  const result = schema.safeParse(c.req.query());
  if (!result.success) {
    throw new ApiError("validation", "Invalid query parameters.", {
      issues: result.error.issues,
    });
  }
  return result.data;
}

/**
 * `/api/v1/invites/*` is called from customer sites by the widget: any origin, never with
 * credentials, so a dashboard cookie can never ride along. Which sites may use a project is
 * checked in the handler against `allowed_domains`.
 */
export const invitesCors: MiddlewareHandler = async (c, next) => {
  if (c.req.method === "OPTIONS") {
    return c.body(null, 204, {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "Authorization, Content-Type",
      "Access-Control-Max-Age": "600",
    });
  }
  try {
    await next();
  } finally {
    c.header("Access-Control-Allow-Origin", "*");
  }
};

/** Every /api/v1 answer is per-user data; never cache it in a shared cache. */
export const noStore: MiddlewareHandler = async (c, next) => {
  await next();
  if (!c.res.headers.has("Cache-Control")) c.header("Cache-Control", "no-store");
};
