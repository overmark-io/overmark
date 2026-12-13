import {
  type ApiError,
  type Comment,
  type CommentDetail,
  type Person,
  type PrincipalRef,
  type Reply,
  splitBody,
  threadOnSiteUrl,
} from "@overmark/shared";
import {
  type CommentContext,
  type CommentSummary,
  MCP_LIMITS,
  type McpPrincipal,
  type McpToolError,
  type ReplySummary,
} from "@overmark/shared/mcp";

// API shapes → what the MCP tools return (MCP design §2.2, §2.3), and errors → tool errors
// (§1.3). Pure: no database, no storage.

const TRUNCATED = "… [truncated]";

/** The body with each known mention token rendered as `@Name`. */
export function renderText(body: string, mentions: readonly Person[]): string {
  return splitBody(body, mentions)
    .map((part) => ("text" in part ? part.text : `@${part.mention.name}`))
    .join("");
}

/** At most `max` characters (whole code points), with `…` when cut. */
export function clip(value: string, max: number): { value: string; cut: boolean } {
  const chars = Array.from(value);
  if (chars.length <= max) return { value, cut: false };
  return { value: `${chars.slice(0, max - 1).join("")}…`, cut: true };
}

const principal = (p: PrincipalRef): McpPrincipal => ({ type: p.type, id: p.id, name: p.name });

export function toSummary(c: Comment): CommentSummary {
  const text = clip(renderText(c.body, c.mentions), MCP_LIMITS.listTextChars);
  return {
    id: c.id,
    status: c.status,
    text: text.value,
    textTruncated: text.cut,
    author: { type: c.author.type, name: c.author.name },
    assignee: c.assignee,
    url: clip(c.url, MCP_LIMITS.listUrlChars).value,
    pageTitle: c.pageTitle,
    selector: c.anchor ? clip(c.anchor.selector, MCP_LIMITS.listSelectorChars).value : null,
    replyCount: c.replyCount,
    hasScreenshot: c.screenshot !== null,
    createdAt: c.createdAt,
    lastActivityAt: c.lastActivityAt,
  };
}

export function toReplySummary(r: Reply): ReplySummary {
  return {
    id: r.id,
    author: principal(r.author),
    text: renderText(r.body, r.mentions),
    body: r.body,
    createdAt: r.createdAt,
    editedAt: r.editedAt,
  };
}

/** The thread as `get_comment` shows it, before the screenshot is read. */
export function toContext(
  c: CommentDetail,
  project: { id: string; name: string },
  publicUrl: string,
): CommentContext {
  return {
    id: c.id,
    project,
    status: c.status,
    text: renderText(c.body, c.mentions),
    body: c.body,
    mentions: c.mentions.map((m) => ({ type: m.type, id: m.id, name: m.name })),
    author: principal(c.author),
    assignee: c.assignee,
    createdAt: c.createdAt,
    lastActivityAt: c.lastActivityAt,
    editedAt: c.editedAt,
    resolvedAt: c.resolvedAt,
    resolvedBy: c.resolvedBy ? principal(c.resolvedBy) : null,
    page: { url: c.url, title: c.pageTitle },
    element: c.anchor,
    viewport: c.viewport,
    userAgent: c.userAgent,
    consoleLogs: c.consoleLogs,
    metadata: c.metadata,
    screenshot: c.screenshot
      ? {
          url: c.screenshot.url,
          contentType: c.screenshot.contentType,
          width: c.screenshot.width,
          height: c.screenshot.height,
          size: c.screenshot.size,
          highlight: c.screenshot.highlight,
          point: c.screenshot.point,
          embedded: false,
        }
      : null,
    links: {
      dashboard: `${publicUrl}/c/${c.id}`,
      site: threadOnSiteUrl(c.url, c.id),
    },
  };
}

export interface GetCommentOutput {
  comment: CommentContext;
  replies: ReplySummary[];
  repliesOmitted: number;
  [key: string]: unknown;
}

const size = (value: unknown) => JSON.stringify(value).length;

function cutBodies<T extends { text: string; body: string; truncated?: true }>(item: T): T {
  const max = MCP_LIMITS.cutBodyChars;
  const text = Array.from(item.text);
  const body = Array.from(item.body);
  if (text.length <= max && body.length <= max) return item;
  const cut = (chars: string[]) =>
    chars.length <= max ? chars.join("") : `${chars.slice(0, max).join("")}${TRUNCATED}`;
  return { ...item, text: cut(text), body: cut(body), truncated: true };
}

/**
 * §2.3: the newest `repliesMax` replies, oldest first; while the result is over `outputChars`,
 * drop the oldest remaining reply; if it still does not fit, cut every body to `cutBodyChars`.
 */
export function capGetComment(
  comment: CommentContext,
  allReplies: readonly ReplySummary[],
  max: number = MCP_LIMITS.outputChars,
): GetCommentOutput {
  let replies = allReplies.slice(-MCP_LIMITS.repliesMax);
  const out = (): GetCommentOutput => ({
    comment,
    replies,
    repliesOmitted: allReplies.length - replies.length,
  });
  let result = out();
  while (replies.length > 0 && size(result) > max) {
    replies = replies.slice(1);
    result = out();
  }
  if (size(result) > max) {
    comment = cutBodies(comment);
    result = out();
  }
  return result;
}

/**
 * Review S1: the longest prefix of `items` whose result, built by `build`, serialises to at most
 * `max` characters (at least one item, so a single huge item still makes progress). Returns how
 * many were kept.
 */
export function fitList<T, R>(
  items: readonly T[],
  build: (kept: readonly T[]) => R,
  max: number = MCP_LIMITS.outputChars,
): { result: R; kept: number } {
  const all = build(items);
  if (items.length <= 1 || size(all) <= max) return { result: all, kept: items.length };
  // Binary search for the longest prefix that fits: at most log2(n) serialisations.
  let lo = 1;
  let hi = items.length - 1;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (size(build(items.slice(0, mid))) <= max) lo = mid;
    else hi = mid - 1;
  }
  return { result: build(items.slice(0, lo)), kept: lo };
}

/** §1.3: what a failed tool call returns. */
export function toolError(code: string, message: string, details?: Record<string, unknown>) {
  const structured: McpToolError = { error: { code, message, ...(details ? { details } : {}) } };
  return {
    isError: true,
    content: [{ type: "text" as const, text: `${code}: ${message}` }],
    structuredContent: structured as unknown as Record<string, unknown>,
  };
}

/** An `ApiError` from a core as a tool error; `not_found` never says whether the id exists. */
export function apiErrorResult(error: ApiError) {
  const message =
    error.code === "not_found" && /comment/i.test(error.message)
      ? "No such comment, or this API key can't see it."
      : error.message;
  return toolError(error.code, message, error.details);
}

export const INTERNAL_MESSAGE = "Something went wrong on the server.";
