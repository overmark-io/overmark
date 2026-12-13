import {
  createMcpHandler,
  isLegacyRequest,
  type McpServerFactory,
  Server,
  WebStandardStreamableHTTPServerTransport,
} from "@modelcontextprotocol/server";
import { ApiError } from "@overmark/shared";
import { busyCode } from "../http/errors";
import type { Who } from "../http/middleware";
import type { V1Deps } from "../http/v1/context";
import { safeError } from "../safe-error";
import { apiErrorResult, INTERNAL_MESSAGE, toolError } from "./format";
import { MCP_INSTRUCTIONS } from "./instructions";
import { inputs, isToolName, isWriteTool, runTool, TOOLS } from "./tools";

// The MCP server (MCP design §1.2): a low-level SDK `Server` per request, stateless, JSON
// responses only. Tool list built once (`tools.ts`); `tools/call` parses the arguments with the
// tool's own zod schema and runs it as the request's API key.

/** What `route.ts` passes per request; never the key itself. */
export interface McpCaller {
  who: Who;
  keyId: string;
  readOnly: boolean;
}

/** `authInfo.extra` carries the caller; the SDK passes it through untouched. */
const CALLER = "overmarkCaller";

function callerOf(extra: Record<string, unknown> | undefined): McpCaller {
  const caller = extra?.[CALLER] as McpCaller | undefined;
  if (!caller) throw new Error("MCP request without a caller");
  return caller;
}

export interface McpServerHandle {
  fetch(request: Request, parsedBody: unknown, caller: McpCaller): Promise<Response>;
}

export function createMcpServer(deps: V1Deps): McpServerHandle {
  const log = deps.logger.child({ component: "mcp" });

  const call = async (caller: McpCaller, name: string, args: unknown) => {
    const start = performance.now();
    const done = (outcome: string) =>
      log.info(
        { tool: name, keyId: caller.keyId, ms: Math.round(performance.now() - start), outcome },
        "tool call",
      );
    if (!isToolName(name)) {
      done("not_found");
      return toolError("not_found", `No tool named ${JSON.stringify(name.slice(0, 64))}.`);
    }
    if (caller.readOnly && isWriteTool(name)) {
      done("read_only");
      return toolError("read_only", "This API key is read-only.");
    }
    const parsed = inputs[name].safeParse(args ?? {});
    if (!parsed.success) {
      done("validation");
      return toolError("validation", "Invalid arguments.", { issues: parsed.error.issues });
    }
    try {
      const out = await runTool(deps, caller.who, name, parsed.data);
      done("ok");
      return {
        content: [
          { type: "text" as const, text: JSON.stringify(out.structured) },
          ...(out.image ? [{ type: "image" as const, ...out.image }] : []),
        ],
        structuredContent: out.structured,
      };
    } catch (error) {
      if (error instanceof ApiError) {
        done(error.code);
        return apiErrorResult(error);
      }
      if (busyCode(error)) {
        done("busy");
        return toolError(
          "busy",
          "This is being changed by another request. Try again in a moment.",
        );
      }
      log.error({ err: safeError(error), tool: name, keyId: caller.keyId }, "tool failed");
      done("internal");
      return toolError("internal", INTERNAL_MESSAGE);
    }
  };

  const factory: McpServerFactory = () => {
    const server = new Server(
      { name: "overmark", version: deps.config.version },
      { capabilities: { tools: {} }, instructions: MCP_INSTRUCTIONS },
    );
    server.setRequestHandler("tools/list", async (_req, ctx) => {
      const caller = callerOf(ctx.http?.authInfo?.extra);
      return { tools: caller.readOnly ? TOOLS.read : TOOLS.all };
    });
    server.setRequestHandler("tools/call", async (req, ctx) => {
      const caller = callerOf(ctx.http?.authInfo?.extra);
      return call(caller, req.params.name, req.params.arguments);
    });
    return server;
  };

  // The 2026-07-28 per-request era. `responseMode: "json"` makes the SDK warn on stderr, and
  // with `auto` nothing streams anyway (no tool sends progress), so it stays the default.
  const modern = createMcpHandler(factory, { legacy: "reject", keepAliveMs: 0 });

  // 2025-era traffic: what `legacy: "stateless"` does, but with JSON responses instead of a
  // one-message SSE stream (no long-lived response, nothing for a proxy to buffer).
  const legacy = async (request: Request, parsedBody: unknown, authInfo: AuthInfoLike) => {
    const server = await factory({ era: "legacy", authInfo, requestInfo: request });
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    await server.connect(transport);
    try {
      return await transport.handleRequest(request, { parsedBody, authInfo });
    } finally {
      transport.close().catch(() => {});
      server.close().catch(() => {});
    }
  };

  return {
    async fetch(request, parsedBody, caller) {
      const authInfo: AuthInfoLike = {
        token: "",
        clientId: caller.keyId,
        scopes: caller.readOnly ? ["read"] : ["read", "write"],
        extra: { [CALLER]: caller },
      };
      if (await isLegacyRequest(request, parsedBody)) {
        return legacy(request, parsedBody, authInfo);
      }
      return modern.fetch(request, { parsedBody, authInfo });
    },
  };
}

interface AuthInfoLike {
  token: string;
  clientId: string;
  scopes: string[];
  extra: Record<string, unknown>;
}
