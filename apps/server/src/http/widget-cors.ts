import type { Db } from "@overmark/db";
import { schema } from "@overmark/db";
import { ApiError, originAllowed } from "@overmark/shared";
import { eq } from "drizzle-orm";
import type { Context, MiddlewareHandler } from "hono";
import { trustedOrigins } from "../auth/auth";
import type { Config } from "../config";
import { projectResource } from "../services/access";
import { clientIp } from "./client-ip";
import type { V1Env } from "./middleware";
import type { Limiter } from "./rate-limit";

// CORS and the Origin check of the widget API (comments design §8.4), one middleware on
// `/w/:publicKey/*`, before rate limits and bodies:
//   1. the project by public key, else 404;
//   2. `Origin` present and one of the project's allowed domains or the instance's own, else 403
//      `origin_not_allowed`; without `Origin` only `Sec-Fetch-Site: same-origin` passes;
//   3. only then the response (errors from later in the chain too) carries
//      `Access-Control-Allow-Origin: <that origin>`; never `*`, never credentials. Every
//      response carries `Vary: Origin`, also one to a request without `Origin` (review L4: a
//      shared cache must not serve that copy to a customer site);
//   4. a preflight is 204 with the allowed methods and headers when 1 and 2 pass, a bare 204
//      otherwise (an unknown key and a foreign origin look the same).
// `Origin` can be forged outside a browser: this limits where the widget runs, the token is what
// authorises.

export const PUBLIC_KEY_PATTERN = /^pk_[A-Za-z0-9_-]{16,64}$/;

const { organization, project } = schema;

/** What the Origin check decided, kept on the request for the widget routes. */
export interface WidgetOrigin {
  /** The request's `Origin`, or null for a same-origin request without one. */
  origin: string | null;
  /** The origin is the instance's own (or a same-origin request). */
  own: boolean;
}

export function widgetCors(deps: {
  db: Db;
  config: Pick<Config, "publicUrl" | "nodeEnv" | "trustedProxyHops">;
  limiter: Limiter;
}): MiddlewareHandler<V1Env> {
  return async (c, next) => {
    const preflight = c.req.method === "OPTIONS";
    const decided = await decide(c, deps);
    if (decided.ok && decided.origin.origin !== null) {
      c.header("Access-Control-Allow-Origin", decided.origin.origin);
    }
    c.header("Vary", "Origin");
    // Every /w/* request counts, preflight and /config included; a 429 after a passed check
    // carries the CORS headers so the widget can read it.
    deps.limiter.hit("widgetIp", clientIp(c, deps.config.trustedProxyHops) ?? "unknown");
    if (preflight) {
      if (!decided.ok) return c.body(null, 204);
      return c.body(null, 204, {
        "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
        "Access-Control-Allow-Headers": "Authorization, Content-Type",
        "Access-Control-Max-Age": "600",
      });
    }
    if (!decided.ok) throw decided.error;
    c.set("widgetProject", decided.project);
    c.set("widgetOrigin", decided.origin);
    try {
      await next();
    } finally {
      if (decided.origin.origin !== null) {
        c.res.headers.set("Access-Control-Allow-Origin", decided.origin.origin);
      }
      appendVary(c.res.headers);
      c.res.headers.delete("Access-Control-Allow-Credentials");
    }
  };
}

function appendVary(headers: Headers): void {
  const vary = headers.get("Vary");
  if (!vary) headers.set("Vary", "Origin");
  else if (!vary.split(",").some((v) => v.trim().toLowerCase() === "origin")) {
    headers.set("Vary", `${vary}, Origin`);
  }
}

type Decision =
  | { ok: true; project: NonNullable<V1Env["Variables"]["widgetProject"]>; origin: WidgetOrigin }
  | { ok: false; error: ApiError };

async function decide(
  c: Context<V1Env>,
  deps: { db: Db; config: Pick<Config, "publicUrl" | "nodeEnv"> },
): Promise<Decision> {
  const key = c.req.param("publicKey") ?? "";
  const notFound = { ok: false as const, error: new ApiError("not_found", "No such project.") };
  if (!PUBLIC_KEY_PATTERN.test(key)) return notFound;
  const [found] = await deps.db
    .select({ row: project, organizationName: organization.name })
    .from(project)
    .innerJoin(organization, eq(organization.id, project.organizationId))
    .where(eq(project.publicKey, key));
  if (!found) return notFound;
  const refused = {
    ok: false as const,
    error: new ApiError("origin_not_allowed", "This site is not allowed for this project."),
  };
  const origin = c.req.header("origin");
  const own = trustedOrigins(deps.config);
  let decided: WidgetOrigin;
  if (origin === undefined) {
    if (c.req.header("sec-fetch-site") !== "same-origin") return refused;
    decided = { origin: null, own: true };
  } else if (own.includes(origin)) {
    decided = { origin, own: true };
  } else if (originAllowed(found.row.allowedDomains, origin)) {
    decided = { origin, own: false };
  } else {
    return refused;
  }
  return {
    ok: true,
    project: { ...found, resource: projectResource(found.row) },
    origin: decided,
  };
}
