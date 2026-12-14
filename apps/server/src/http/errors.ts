import { ApiError } from "@overmark/shared";
import type { Context } from "hono";
import { HTTPException } from "hono/http-exception";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import type { Logger } from "../logger";
import { safeError } from "../safe-error";
import { loggablePath } from "./auth-routes";

export { ApiError };

/** `app.onError`: every error leaves as `{ error: { code, message, details? } }`. */
export function createErrorHandler(logger: Logger) {
  return (error: Error, c: Context) => {
    if (error instanceof ApiError) {
      if (error.code === "subscription_required" && c.get("bearerOnly"))
        return c.json(
          new ApiError("plan_limit_reached", error.message, error.details).toBody(),
          402,
        );
      // 429 and the 503s that say when to come back (upload slots, storage) (review R12).
      if (typeof error.details?.retryAfter === "number") {
        c.header("Retry-After", String(error.details.retryAfter));
      }
      return c.json(error.toBody(), error.status as ContentfulStatusCode);
    }
    if (error instanceof HTTPException && error.status < 500) {
      const code = error.status === 404 ? "not_found" : "validation";
      return c.json(new ApiError(code, error.message || "Bad request.").toBody(), error.status);
    }
    // Review V10: the client went away while its body was read. Nobody is there to answer and
    // nothing went wrong on our side: one info line, no stack, not a 500 in the request log.
    if (isClientClosed(error, c.req.raw)) {
      logger.info(
        { method: c.req.method, path: loggablePath(c.req.path) },
        "client closed the connection",
      );
      return c.body(null, CLIENT_CLOSED_STATUS as ContentfulStatusCode);
    }
    // Review V7: a busy row (lock timeout) or a statement that ran too long is the backstop of
    // the pool's timeouts at work, not a bug: 503 with Retry-After, and a warning without stack.
    const busy = busyCode(error);
    if (busy) {
      logger.warn(
        { code: busy, method: c.req.method, path: loggablePath(c.req.path) },
        "database busy",
      );
      c.header("Retry-After", String(BUSY_RETRY_AFTER_SECONDS));
      const err = new ApiError(
        "busy",
        busy === "55P03" || busy === "40P01"
          ? "This is being changed by another request. Try again in a moment."
          : "The request took too long. Try again in a moment.",
        { retryAfter: BUSY_RETRY_AFTER_SECONDS },
      );
      return c.json(err.toBody(), 503);
    }
    // Path only, never the query string, and never a failed statement's parameters.
    logger.error(
      { err: safeError(error), method: c.req.method, path: loggablePath(c.req.path) },
      "unhandled error",
    );
    return c.json(new ApiError("internal", "Something went wrong.").toBody(), 500);
  };
}

/** Seconds a client should wait after a 503 `busy`. */
export const BUSY_RETRY_AFTER_SECONDS = 5;

/**
 * Status recorded for a request whose client closed the connection before the answer (nginx's
 * convention); nobody receives it, it only keeps such requests apart from 4xx and 5xx in the log.
 */
export const CLIENT_CLOSED_STATUS = 499;

/**
 * Postgres lock_timeout (55P03), statement_timeout (57014) or a deadlock that still occurred
 * despite the lock order (40P01, comments design §5.2), also when Drizzle wrapped it.
 */
export function busyCode(error: unknown): "55P03" | "57014" | "40P01" | null {
  for (let e: unknown = error, depth = 0; e && depth < 3; depth++) {
    const code = (e as { code?: unknown }).code;
    if (code === "55P03" || code === "57014" || code === "40P01") return code;
    e = (e as { cause?: unknown }).cause;
  }
  return null;
}

/**
 * Whether `error` is Node's "aborted" (ECONNRESET) from reading the body of a request whose
 * client has gone, or an abort of the request's own signal.
 */
export function isClientClosed(error: unknown, request: Request): boolean {
  const code = (error as { code?: unknown }).code;
  const message = (error as { message?: unknown }).message;
  if (code === "ECONNRESET" && message === "aborted") return true;
  const name = (error as { name?: unknown }).name;
  return request.signal?.aborted === true && (code === "ABORT_ERR" || name === "AbortError");
}
