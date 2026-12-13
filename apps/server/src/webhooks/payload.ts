import { type DbOrTx, schema } from "@overmark/db";
import {
  type ConsoleEntry,
  type MetadataValue,
  type Person,
  splitBody,
  threadOnSiteUrl,
} from "@overmark/shared";
import { WEBHOOK_LIMITS } from "@overmark/shared/limits";
import type { WebhookEvent } from "@overmark/shared/types";
import { and, eq, inArray } from "drizzle-orm";
import type { DomainEvent } from "../events";
import { mentionedPeople } from "../services/comments/mentions";
import {
  type CommentView,
  commentQuery,
  type ReplyView,
  replyQuery,
} from "../services/comments/serialize";
import { visibleComments } from "../services/comments/visibility";

// Webhook payloads (MCP and webhooks design §3.3). Built once per event inside the change's
// transaction, serialised once, and stored as the exact bytes that get signed. Console log
// entries are left out (count only); the full context is one `GET /api/v1/comments/:id` away.

const { comment, commentReply, organization, project, user } = schema;

export type WebhookChange =
  | { field: "body" }
  | { field: "screenshot" }
  | { field: "status"; from: string; to: string }
  | {
      field: "assignee";
      from: { id: string; name: string } | null;
      to: { id: string; name: string } | null;
      cause: "assign" | "access_removed";
    };

export interface PayloadPrincipal {
  type: "user" | "guest" | "api_key" | "system";
  id: string | null;
  name: string;
}

export interface CommentPayload {
  id: string;
  status: string;
  text: string;
  body: string;
  mentions: { type: "user" | "guest"; id: string; name: string }[];
  author: { type: string; id: string; name: string };
  assignee: { id: string; name: string } | null;
  url: string;
  pageTitle: string | null;
  element: {
    selector: string;
    xpath: string;
    textSnippet: string;
    offsetX: number;
    offsetY: number;
  } | null;
  viewport: { w: number; h: number; dpr: number; scrollX: number; scrollY: number } | null;
  userAgent: string | null;
  metadata: Record<string, MetadataValue>;
  consoleLogCount: number;
  screenshot: { url: string; width: number; height: number } | null;
  replyCount: number;
  createdAt: string;
  lastActivityAt: string;
  resolvedAt: string | null;
  links: { dashboard: string; site: string | null };
  truncated?: true;
}

export interface ReplyPayload {
  id: string;
  text: string;
  body: string;
  mentions: { type: "user" | "guest"; id: string; name: string }[];
  author: { type: string; id: string; name: string };
  createdAt: string;
  editedAt: string | null;
  truncated?: true;
}

export interface EventPayload {
  type: WebhookEvent;
  timestamp: string;
  data: {
    eventId: string;
    organization: { id: string; name: string };
    project: { id: string; name: string };
    actor: PayloadPrincipal;
    comment: CommentPayload;
    reply: ReplyPayload | { id: string } | null;
    changes: WebhookChange[];
  };
}

export interface TestPayload {
  type: "webhook.test";
  timestamp: string;
  data: {
    project: { id: string; name: string };
    endpoint: { id: string };
    message: string;
  };
}

/** The webhook event a domain event becomes; null = none (`comment.mentioned`). */
export function webhookEventOf(event: DomainEvent): WebhookEvent | null {
  switch (event.type) {
    case "comment.created":
    case "comment.deleted":
    case "reply.created":
    case "reply.updated":
    case "reply.deleted":
      return event.type;
    case "comment.updated":
    case "comment.status_changed":
    case "comment.assigned":
      return "comment.updated";
    case "comment.mentioned":
      return null;
  }
}

/** The body with each known mention token as `@Name`. */
export function renderText(body: string, mentions: readonly Person[]): string {
  return splitBody(body, mentions)
    .map((part) => ("text" in part ? part.text : `@${part.mention.name}`))
    .join("");
}

const iso = (d: Date | null) => (d === null ? null : d.toISOString());
const person = (p: Person) => ({ type: p.type, id: p.id, name: p.name });
const nameOf = (type: string, snapshot: string, current: string | null) =>
  type === "user" && current ? current : snapshot;

export function commentPayload(
  row: CommentView,
  mentions: readonly Person[],
  publicUrl: string,
): CommentPayload {
  return {
    id: row.id,
    status: row.status,
    text: renderText(row.body, mentions),
    body: row.body,
    mentions: mentions.map(person),
    author: {
      type: row.authorType,
      id: row.authorId,
      name: nameOf(row.authorType, row.authorName, row.authorUserName),
    },
    assignee:
      row.assigneeUserId === null ? null : { id: row.assigneeUserId, name: row.assigneeName ?? "" },
    url: row.url,
    pageTitle: row.pageTitle,
    element:
      row.selector === null
        ? null
        : {
            selector: row.selector,
            xpath: row.xpath ?? "",
            textSnippet: row.textSnippet ?? "",
            offsetX: row.offsetX ?? 0,
            offsetY: row.offsetY ?? 0,
          },
    viewport:
      row.viewportW === null
        ? null
        : {
            w: row.viewportW,
            h: row.viewportH ?? 0,
            dpr: row.dpr ?? 1,
            scrollX: row.scrollX ?? 0,
            scrollY: row.scrollY ?? 0,
          },
    userAgent: row.userAgent,
    metadata: row.metadata as Record<string, MetadataValue>,
    consoleLogCount: (row.consoleLogs as ConsoleEntry[]).length,
    screenshot:
      row.shotId === null
        ? null
        : {
            url: `${publicUrl}/api/v1/attachments/${row.shotId}`,
            width: row.shotWidth ?? 0,
            height: row.shotHeight ?? 0,
          },
    replyCount: row.replyCount,
    createdAt: row.createdAtExact,
    lastActivityAt: row.lastActivityAtExact,
    resolvedAt: iso(row.resolvedAt),
    links: {
      dashboard: `${publicUrl}/c/${row.id}`,
      site: threadOnSiteUrl(row.url, row.id),
    },
  };
}

export function replyPayload(row: ReplyView, mentions: readonly Person[]): ReplyPayload {
  return {
    id: row.id,
    text: renderText(row.body, mentions),
    body: row.body,
    mentions: mentions.map(person),
    author: {
      type: row.authorType,
      id: row.authorId,
      name: nameOf(row.authorType, row.authorName, row.authorUserName),
    },
    createdAt: row.createdAt.toISOString(),
    editedAt: iso(row.editedAt),
  };
}

const CUT = 2000;
const cutText = (s: string) =>
  Array.from(s).length > CUT ? Array.from(s).slice(0, CUT).join("") : s;

/**
 * The bytes that get signed: `JSON.stringify(payload)`. Over 64 KiB, the comment's and reply's
 * `text`/`body` are cut to 2 000 characters and marked `truncated: true`.
 */
export function serializePayload(payload: EventPayload | TestPayload): string {
  const out = JSON.stringify(payload);
  if (
    Buffer.byteLength(out, "utf8") <= WEBHOOK_LIMITS.payloadMaxBytes ||
    payload.type === "webhook.test"
  ) {
    return out;
  }
  const p = payload as EventPayload;
  const cutBodies = <T extends { text: string; body: string; truncated?: true }>(o: T): T => {
    const text = cutText(o.text);
    const body = cutText(o.body);
    if (text === o.text && body === o.body) return o;
    return { ...o, text, body, truncated: true };
  };
  const reply = p.data.reply && "body" in p.data.reply ? cutBodies(p.data.reply) : p.data.reply;
  return JSON.stringify({
    ...p,
    data: { ...p.data, comment: cutBodies(p.data.comment), reply },
  });
}

async function userNames(tx: DbOrTx, ids: (string | null)[]): Promise<Map<string, string>> {
  const wanted = [...new Set(ids.filter((id): id is string => id !== null))];
  if (wanted.length === 0) return new Map();
  const rows = await tx
    .select({ id: user.id, name: user.name })
    .from(user)
    .where(inArray(user.id, wanted));
  return new Map(rows.map((r) => [r.id, r.name]));
}

/** What `data.changes` says for one domain event. */
export async function changesOf(tx: DbOrTx, event: DomainEvent): Promise<WebhookChange[]> {
  switch (event.type) {
    case "comment.updated":
      return event.fields.map((field) => ({ field }));
    case "comment.status_changed":
      return [{ field: "status", from: event.from, to: event.to }];
    case "comment.assigned": {
      const names = await userNames(tx, [event.from, event.to]);
      const ref = (id: string | null) => (id === null ? null : { id, name: names.get(id) ?? "" });
      return [{ field: "assignee", from: ref(event.from), to: ref(event.to), cause: event.cause }];
    }
    default:
      return [];
  }
}

/**
 * The payload of `event`, read through `tx`; null when the thread is already gone. Webhook
 * endpoints belong to the project (set up by staff who see every thread), so the thread is read
 * with the whole project as scope, through `visibleComments` like every other reader.
 */
/** The principal the payload reader passes to `visibleComments` (see `buildPayload`). */
const WEBHOOK_READER = { type: "api_key", id: "webhooks" } as const;

export async function buildPayload(
  tx: DbOrTx,
  event: DomainEvent,
  type: WebhookEvent,
  publicUrl: string,
): Promise<EventPayload | null> {
  const [names] = await tx
    .select({ projectName: project.name, organizationName: organization.name })
    .from(project)
    .innerJoin(organization, eq(organization.id, project.organizationId))
    .where(eq(project.id, event.projectId));
  if (!names) return null;
  // Webhooks read as the project's staff would: every thread of the project, nothing of other
  // projects. `visibleComments` needs a principal; with the whole project in `all` and nothing in
  // `own` it never matches on who that is, so this one stands for "the webhook reader" (review N7).
  const scope = { all: [event.projectId], own: [] };
  const [row] = await commentQuery(tx).where(
    and(
      eq(comment.id, event.commentId),
      eq(comment.projectId, event.projectId),
      visibleComments(WEBHOOK_READER, scope),
    ),
  );
  if (!row) return null;
  const mentions = await mentionedPeople(tx, [row.id]);
  let reply: EventPayload["data"]["reply"] = null;
  if (event.type === "reply.deleted") {
    reply = { id: event.replyId };
  } else if (event.type === "reply.created" || event.type === "reply.updated") {
    const [r] = await replyQuery(tx).where(
      and(eq(commentReply.id, event.replyId), eq(commentReply.commentId, row.id)),
    );
    reply = r ? replyPayload(r, mentions.get(`${row.id}:${r.id}`) ?? []) : { id: event.replyId };
  }
  return {
    type,
    timestamp: event.at,
    data: {
      eventId: event.id,
      organization: { id: event.organizationId, name: names.organizationName },
      project: { id: event.projectId, name: names.projectName },
      actor: { type: event.actor.type, id: event.actor.id, name: event.actor.name },
      comment: commentPayload(row, mentions.get(row.id) ?? [], publicUrl),
      reply,
      changes: await changesOf(tx, event),
    },
  };
}

export function testPayload(
  projectRef: { id: string; name: string },
  endpointId: string,
  at: Date = new Date(),
): TestPayload {
  return {
    type: "webhook.test",
    timestamp: at.toISOString(),
    data: { project: projectRef, endpoint: { id: endpointId }, message: "Test from Overmark" },
  };
}
