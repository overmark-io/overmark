import { ApiError } from "@overmark/shared";
import { MCP_LIMITS } from "@overmark/shared/mcp";
import { type Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { resolveActor } from "../auth/actor";
import { trustedOrigins } from "../auth/auth";
import { clientIp } from "../http/client-ip";
import { isClientClosed } from "../http/errors";
import type { V1Deps } from "../http/v1/context";
import { createMcpServer } from "./server";

// POST /mcp (MCP design §1.2): method, Origin, body (one message, never a batch), then the API key (body first, review N2),
// then the SDK. Cookies are never read; no CORS header is ever sent.

const NOT_POST =
  "This is Overmark's MCP endpoint. Send JSON-RPC with POST; see Organization settings → Agents (MCP).";

const NEED_KEY = "Send an Overmark API key as Authorization: Bearer omk_…";

/** Everything but the content type and the MCP headers the SDK reads; never a credential. */
const FORWARDED = new Set([
  "accept",
  "content-type",
  "mcp-protocol-version",
  "mcp-method",
  "mcp-name",
  "mcp-session-id",
  "last-event-id",
]);

function errorBody(
  c: Context,
  status: 401 | 403 | 405 | 413 | 415 | 429,
  code: string,
  message: string,
  headers: Record<string, string> = {},
) {
  return c.json({ error: { code, message } }, status, { "Cache-Control": "no-store", ...headers });
}

const rpcError = (c: Context, code: number, message: string) =>
  c.json({ jsonrpc: "2.0", error: { code, message }, id: null }, 400, {
    "Cache-Control": "no-store",
  });

export function mcpRoutes(deps: V1Deps) {
  const app = new Hono();
  const server = createMcpServer(deps);
  const challenge = { "WWW-Authenticate": 'Bearer realm="overmark"' };

  /** A 401, counted per address; past the limit it becomes the 429. */
  const unauthorized = (
    c: Context,
    code: "unauthenticated" | "invalid_api_key",
    message: string,
  ) => {
    try {
      deps.limiter.hit("mcpUnauthIp", clientIp(c, deps.config.trustedProxyHops) ?? "unknown");
    } catch (error) {
      if (error instanceof ApiError && error.code === "rate_limited") {
        return errorBody(c, 429, error.code, error.message, {
          "Retry-After": String(error.details?.retryAfter ?? 60),
        });
      }
      throw error;
    }
    return errorBody(c, 401, code, message, challenge);
  };

  app.use(
    "*",
    bodyLimit({
      maxSize: MCP_LIMITS.bodyBytes,
      onError: (c) =>
        errorBody(
          c,
          413,
          "payload_too_large",
          `Request bodies are limited to ${MCP_LIMITS.bodyBytes / 1024} kB.`,
        ),
    }),
  );

  app.all("/", async (c) => {
    if (c.req.method !== "POST") {
      return errorBody(c, 405, "method_not_allowed", NOT_POST, { Allow: "POST" });
    }
    const origin = c.req.header("origin");
    if (origin !== undefined && !trustedOrigins(deps.config).includes(origin)) {
      return errorBody(c, 403, "csrf", "Cross-site request refused: foreign Origin.");
    }
    if (!/^application\/json\b/i.test(c.req.header("content-type") ?? "")) {
      return errorBody(
        c,
        415,
        "unsupported_media_type",
        "Send JSON-RPC with Content-Type: application/json.",
      );
    }
    let parsedBody: unknown;
    try {
      parsedBody = JSON.parse(await c.req.text());
    } catch (error) {
      if (isClientClosed(error, c.req.raw)) throw error;
      return rpcError(c, -32700, "Parse error");
    }
    // A batch would run up to 100 tool calls for one hit on the key's rate limit (review B1).
    // The MCP spec dropped batching in 2025-06-18; no client we target sends one.
    if (Array.isArray(parsedBody)) {
      return rpcError(
        c,
        -32600,
        "Batches are not supported. Send one JSON-RPC message per request.",
      );
    }

    // Body first, then the actor (review N2). Cookies never count here.
    const headers = new Headers(c.req.raw.headers);
    headers.delete("cookie");
    let resolved: Awaited<ReturnType<typeof resolveActor>>;
    try {
      resolved = await resolveActor(deps, headers);
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      if (error.code === "rate_limited") {
        return errorBody(c, 429, error.code, error.message, {
          "Retry-After": String(error.details?.retryAfter ?? 60),
        });
      }
      if (error.code === "invalid_api_key")
        return unauthorized(c, "invalid_api_key", error.message);
      return unauthorized(c, "unauthenticated", NEED_KEY);
    }
    const { actor } = resolved;
    if (actor.type !== "api_key") return unauthorized(c, "unauthenticated", NEED_KEY);

    // The SDK sees the MCP headers only: no key, no cookie, no body to read again.
    const forward = new Headers();
    for (const [name, value] of c.req.raw.headers) {
      if (FORWARDED.has(name)) forward.set(name, value);
    }
    const request = new Request(c.req.url, {
      method: "POST",
      headers: forward,
      signal: c.req.raw.signal,
    });
    const res = await server.fetch(request, parsedBody, {
      who: {
        resolved,
        actor,
        label: resolved.label,
        ip: clientIp(c, deps.config.trustedProxyHops),
      },
      keyId: actor.keyId,
      readOnly: actor.readOnly,
    });
    const out = new Response(res.body, res);
    out.headers.set("Cache-Control", "no-store");
    out.headers.set("X-Content-Type-Options", "nosniff");
    return out;
  });

  return app;
}
