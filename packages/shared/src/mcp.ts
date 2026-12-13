import type { CommentStatus, ConsoleEntry, MetadataValue, PrincipalType } from "./comments";
import type { ScreenshotType } from "./limits";

// Overmark's MCP server (MCP design §2): its path, limits, tool names and the shapes its tools
// return as `structuredContent`. Zod-free (export `./mcp`), so the dashboard's "Agents (MCP)"
// page can use it without pulling in zod.

/** Where the server answers MCP (Streamable HTTP, POST only). */
export const MCP_PATH = "/mcp";

export const MCP_LIMITS = {
  /** Largest JSON-RPC request body, as everywhere under /api/v1. */
  bodyBytes: 65_536,
  listDefault: 20,
  listMax: 50,
  /** `text` of a comment in a list. */
  listTextChars: 300,
  listSelectorChars: 300,
  /** `url` of a comment in a list; the full one is in `get_comment` (review S1). */
  listUrlChars: 500,
  /**
   * Serialised `structuredContent` of one result (Claude Code's default cap is 25 000 tokens).
   * `list_comments` and `list_projects` drop items from the end to fit (review S1).
   */
  outputChars: 60_000,
  /** Replies `get_comment` returns at most (the newest). */
  repliesMax: 50,
  /** Larger screenshots are linked, not embedded. */
  screenshotEmbedBytes: 1_048_576,
  peopleMax: 20,
  projectsMax: 200,
  /** Each body is cut to this when a `get_comment` result is still too large. */
  cutBodyChars: 4000,
} as const;

/** Read tools first; read-only keys see only those. */
export const MCP_READ_TOOLS = [
  "list_projects",
  "list_comments",
  "get_comment",
  "list_people",
] as const;
export const MCP_WRITE_TOOLS = [
  "reply_to_comment",
  "update_comment_status",
  "assign_comment",
] as const;
export const MCP_TOOL_NAMES = [...MCP_READ_TOOLS, ...MCP_WRITE_TOOLS] as const;
export type McpToolName = (typeof MCP_TOOL_NAMES)[number];

export interface McpPrincipal {
  type: PrincipalType;
  id: string;
  name: string;
}

/** `list_projects`: `projectsOmitted` is set when the list was cut to fit `outputChars`. */
export interface McpProject {
  id: string;
  name: string;
  organization: { id: string; name: string };
  allowedDomains: string[];
  counts: { open: number; inProgress: number; resolved: number };
}

/** A thread in `list_comments`. */
export interface CommentSummary {
  id: string;
  status: CommentStatus;
  /** Mentions rendered as `@Name`, at most `listTextChars`. */
  text: string;
  textTruncated: boolean;
  author: { type: PrincipalType; name: string };
  assignee: { id: string; name: string } | null;
  url: string;
  pageTitle: string | null;
  selector: string | null;
  replyCount: number;
  hasScreenshot: boolean;
  createdAt: string;
  lastActivityAt: string;
}

export type ScreenshotNotEmbeddedReason =
  | "too_large"
  | "missing"
  | "storage_unavailable"
  | "not_requested"
  /** The key is over its screenshot-read budget; the URL still works later (review N4). */
  | "rate_limited";

/** A thread in `get_comment`: everything an agent needs to find and fix the problem. */
export interface CommentContext {
  id: string;
  project: { id: string; name: string };
  status: CommentStatus;
  /** Mentions rendered as `@Name`. */
  text: string;
  /** The raw body with `@[user:<id>]` tokens. */
  body: string;
  mentions: { type: "user" | "guest"; id: string; name: string }[];
  author: McpPrincipal;
  assignee: { id: string; name: string } | null;
  createdAt: string;
  lastActivityAt: string;
  editedAt: string | null;
  resolvedAt: string | null;
  resolvedBy: McpPrincipal | null;
  page: { url: string; title: string | null };
  /** The pinned element. */
  element: {
    selector: string;
    xpath: string;
    textSnippet: string;
    offsetX: number;
    offsetY: number;
  } | null;
  viewport: { w: number; h: number; dpr: number; scrollX: number; scrollY: number } | null;
  userAgent: string | null;
  consoleLogs: ConsoleEntry[];
  metadata: Record<string, MetadataValue>;
  screenshot: {
    url: string;
    contentType: ScreenshotType;
    width: number;
    height: number;
    size: number;
    /** The pinned element's box, as fractions of the image. */
    highlight: { x: number; y: number; w: number; h: number } | null;
    point: { x: number; y: number } | null;
    embedded: boolean;
    notEmbeddedReason?: ScreenshotNotEmbeddedReason;
  } | null;
  links: { dashboard: string; site: string | null };
  /** Set when `text`/`body` were cut to fit the output cap. */
  truncated?: true;
}

export interface ReplySummary {
  id: string;
  author: McpPrincipal;
  text: string;
  body: string;
  createdAt: string;
  editedAt: string | null;
  truncated?: true;
}

export interface McpPerson {
  type: "user" | "guest";
  id: string;
  name: string;
  staff: boolean;
  /** The token to put in a reply body to mention this person. */
  mention: string;
}

/** `structuredContent` of a tool error. */
export interface McpToolError {
  error: { code: string; message: string; details?: Record<string, unknown> };
}
