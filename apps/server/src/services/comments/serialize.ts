import { type DbOrTx, schema } from "@overmark/db";
import type {
  Actor,
  Comment,
  CommentDetail,
  CommentStatus,
  ConsoleEntry,
  MetadataValue,
  Person,
  PrincipalRef,
  PrincipalType,
  Reply,
  Screenshot,
} from "@overmark/shared";
import { can } from "@overmark/shared";
import { and, eq, getTableColumns, inArray, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { type ProjectRow, projectResource } from "../access";
import { exactTimestamp } from "../cursor";
import { manageDecision } from "./access";
import { mentionedPeople } from "./mentions";
import { listPeople } from "./people";
import { principalOf } from "./visibility";

// Rows → API shapes (comments design §8.1). Names of users are read at read time (one left
// join per reference); guests and API keys keep the snapshot taken when they wrote. `mentions`,
// `unread` and `following` come from `loadExtras`, read for the rows of one response; `unread`
// and `following` are null for API keys.

const { attachment, comment, commentFollower, commentRead, commentReply, user } = schema;

const authorUser = alias(user, "author_user");
const assigneeUser = alias(user, "assignee_user");
const resolverUser = alias(user, "resolver_user");
const replyAuthorUser = alias(user, "reply_author_user");
const editorUser = alias(user, "editor_user");
const shot = alias(attachment, "shot");
const replyEditorUser = alias(user, "reply_editor_user");

const commentFields = {
  ...getTableColumns(comment),
  authorUserName: authorUser.name,
  assigneeName: assigneeUser.name,
  resolverUserName: resolverUser.name,
  editorUserName: editorUser.name,
  shotId: shot.id,
  shotContentType: shot.contentType,
  shotWidth: shot.width,
  shotHeight: shot.height,
  shotSize: shot.size,
  shotHighlight: shot.highlight,
  shotPoint: shot.point,
  shotCreatedAt: shot.createdAt,
  lastActivityAtExact: exactTimestamp(comment.lastActivityAt),
  createdAtExact: exactTimestamp(comment.createdAt),
};

/** `select` of comments with every name the response needs; add `.where(…)`. */
export function commentQuery(db: DbOrTx) {
  return (
    db
      .select(commentFields)
      .from(comment)
      .leftJoin(
        authorUser,
        and(eq(comment.authorType, "user"), eq(authorUser.id, comment.authorId)),
      )
      .leftJoin(assigneeUser, eq(assigneeUser.id, comment.assigneeUserId))
      .leftJoin(
        resolverUser,
        and(eq(comment.resolvedByType, "user"), eq(resolverUser.id, comment.resolvedById)),
      )
      .leftJoin(
        editorUser,
        and(eq(comment.editedByType, "user"), eq(editorUser.id, comment.editedById)),
      )
      // At most one row: a comment has one screenshot (unique index, screenshots design §7.6).
      .leftJoin(shot, and(eq(shot.commentId, comment.id), eq(shot.kind, "screenshot")))
      .$dynamic()
  );
}

export type CommentView = Awaited<ReturnType<ReturnType<typeof commentQuery>["execute"]>>[number];

const replyFields = {
  ...getTableColumns(commentReply),
  authorUserName: replyAuthorUser.name,
  editorUserName: replyEditorUser.name,
};

/** `select` of replies with the author's current name; add `.where(…)`. */
export function replyQuery(db: DbOrTx) {
  return db
    .select(replyFields)
    .from(commentReply)
    .leftJoin(
      replyAuthorUser,
      and(eq(commentReply.authorType, "user"), eq(replyAuthorUser.id, commentReply.authorId)),
    )
    .leftJoin(
      replyEditorUser,
      and(eq(commentReply.editedByType, "user"), eq(replyEditorUser.id, commentReply.editedById)),
    )
    .$dynamic();
}

export type ReplyView = Awaited<ReturnType<ReturnType<typeof replyQuery>["execute"]>>[number];

const iso = (d: Date | null) => (d === null ? null : d.toISOString());

function principalRef(type: string, id: string, snapshot: string, current: string | null) {
  return {
    type: type as PrincipalType,
    id,
    name: type === "user" && current ? current : snapshot,
  } satisfies PrincipalRef;
}

function editedByRef(row: {
  editedByType: string | null;
  editedById: string | null;
  editedByName: string | null;
  editorUserName: string | null;
}): PrincipalRef | null {
  if (row.editedByType === null || row.editedById === null) return null;
  return principalRef(row.editedByType, row.editedById, row.editedByName ?? "", row.editorUserName);
}

function origin(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return "";
  }
}

/** Whether `actor` is the author of a row with these author columns. */
export function isAuthor(actor: Actor, row: { authorType: string; authorId: string }): boolean {
  switch (actor.type) {
    case "user":
      return row.authorType === "user" && row.authorId === actor.userId;
    case "guest":
      return row.authorType === "guest" && row.authorId === actor.guestId;
    case "api_key":
      return row.authorType === "api_key" && row.authorId === actor.keyId;
    case "anonymous":
      return false;
  }
}

/**
 * Metadata and the user agent can carry data from the reporter's page: only staff (who pass
 * `comment.moderate`), API keys (read-only ones too) and the author see them (§4.2). Console
 * logs are not among them: they go to whoever may see the comment, like its screenshot
 * (screenshots design §12, owner answer 3).
 */
export function seesDiagnostics(actor: Actor, project: ProjectRow, row: CommentView): boolean {
  if (actor.type === "api_key") return true;
  if (isAuthor(actor, row)) return true;
  return can(actor, "comment.moderate", projectResource(project)).allowed;
}

/** Per-response data that is not on the comment row: mentions and the reader's own state. */
export interface Extras {
  /** By `commentId` (the comment's own body) or `commentId:replyId`. */
  mentions: Map<string, Person[]>;
  /** By comment id; null for API keys. */
  state: Map<string, { unread: boolean; following: boolean }> | null;
  /** `PUBLIC_URL`, for the absolute URL of a screenshot. */
  publicUrl: string;
}

/**
 * Mentions of the given threads (and their replies) and, for a person, whether each is unread
 * and followed. Call only with threads already shown to `actor`. A reader with
 * `comment.read.all` on the thread's project sees every mentioned person, also one who has left
 * the project since (review L9). Any other reader sees a mentioned person only when they could
 * list them (`listPeople`) or is that person; any other token stays literal text, so a response
 * never names someone outside the reader's people.
 */
export async function loadExtras(
  db: DbOrTx,
  actor: Actor,
  rows: readonly { id: string; projectId: string }[],
  projects: readonly ProjectRow[],
  publicUrl: string,
): Promise<Extras> {
  const ids = [...new Set(rows.map((r) => r.id))];
  const me = principalOf(actor);
  const raw = await mentionedPeople(db, ids);
  const mentions = new Map<string, Person[]>();
  if (raw.size > 0) {
    const projectOf = new Map(rows.map((r) => [r.id, r.projectId]));
    const threadOf = (k: string) => projectOf.get(k.split(":")[0] ?? "") ?? "";
    const listed = new Map<string, Set<string> | "all">();
    for (const p of projects) {
      const keys = [...raw.keys()].filter((k) => threadOf(k) === p.id);
      if (keys.length === 0) continue;
      if (can(actor, "comment.read.all", projectResource(p)).allowed) {
        listed.set(p.id, "all");
        continue;
      }
      const only = new Map<string, Pick<Person, "type" | "id">>();
      for (const k of keys) for (const x of raw.get(k) ?? []) only.set(`${x.type}:${x.id}`, x);
      const people = await listPeople(db, actor, p, { limit: null, only: [...only.values()] });
      listed.set(p.id, new Set(people.map((x) => `${x.type}:${x.id}`)));
    }
    for (const [k, people] of raw) {
      const allowed = listed.get(threadOf(k));
      const shown = people.filter(
        (x) =>
          allowed === "all" ||
          allowed?.has(`${x.type}:${x.id}`) ||
          (me !== null && me.type === x.type && me.id === x.id),
      );
      if (shown.length > 0) mentions.set(k, shown);
    }
  }
  if (me === null || me.type === "api_key" || ids.length === 0) {
    return {
      mentions,
      state: me === null || me.type === "api_key" ? null : new Map(),
      publicUrl,
    };
  }
  const state = await db
    .select({
      id: comment.id,
      unread: sql<boolean>`${comment.lastActivityAt} > coalesce(${commentRead.lastReadAt}, '-infinity'::timestamptz)`,
      following: sql<boolean>`${commentFollower.commentId} is not null`,
    })
    .from(comment)
    .leftJoin(
      commentRead,
      and(
        eq(commentRead.commentId, comment.id),
        eq(commentRead.personType, me.type),
        eq(commentRead.personId, me.id),
      ),
    )
    .leftJoin(
      commentFollower,
      and(
        eq(commentFollower.commentId, comment.id),
        eq(commentFollower.personType, me.type),
        eq(commentFollower.personId, me.id),
      ),
    )
    .where(inArray(comment.id, ids));
  return {
    mentions,
    state: new Map(state.map((r) => [r.id, { unread: r.unread, following: r.following }])),
    publicUrl,
  };
}

/** The screenshot of a comment row, from the joined `attachment` row (never from storage). */
function screenshotOf(row: CommentView, publicUrl: string): Screenshot | null {
  if (row.shotId === null) return null;
  return {
    id: row.shotId,
    url: `${publicUrl}/api/v1/attachments/${row.shotId}`,
    contentType: row.shotContentType as Screenshot["contentType"],
    width: row.shotWidth ?? 0,
    height: row.shotHeight ?? 0,
    size: row.shotSize ?? 0,
    highlight: (row.shotHighlight as Screenshot["highlight"]) ?? null,
    point: (row.shotPoint as Screenshot["point"]) ?? null,
    createdAt: (row.shotCreatedAt ?? row.createdAt).toISOString(),
  };
}

export function toComment(
  actor: Actor,
  project: ProjectRow,
  row: CommentView,
  extras: Extras,
): Comment {
  const state = extras.state?.get(row.id);
  const hasAnchor = row.selector !== null;
  const hasViewport = row.viewportW !== null;
  return {
    id: row.id,
    projectId: row.projectId,
    author: principalRef(row.authorType, row.authorId, row.authorName, row.authorUserName),
    body: row.body,
    mentions: extras.mentions.get(row.id) ?? [],
    status: row.status as CommentStatus,
    assignee:
      row.assigneeUserId === null ? null : { id: row.assigneeUserId, name: row.assigneeName ?? "" },
    resolvedAt: iso(row.resolvedAt),
    resolvedBy:
      row.resolvedByType === null || row.resolvedById === null
        ? null
        : principalRef(
            row.resolvedByType,
            row.resolvedById,
            row.resolvedByName ?? "",
            row.resolverUserName,
          ),
    url: row.url,
    urlOrigin: origin(row.url),
    urlPath: row.urlPath,
    pageTitle: row.pageTitle,
    anchor: hasAnchor
      ? {
          selector: row.selector ?? "",
          xpath: row.xpath ?? "",
          textSnippet: row.textSnippet ?? "",
          offsetX: row.offsetX ?? 0,
          offsetY: row.offsetY ?? 0,
        }
      : null,
    viewport: hasViewport
      ? {
          w: row.viewportW ?? 0,
          h: row.viewportH ?? 0,
          dpr: row.dpr ?? 1,
          scrollX: row.scrollX ?? 0,
          scrollY: row.scrollY ?? 0,
        }
      : null,
    replyCount: row.replyCount,
    lastActivityAt: row.lastActivityAtExact,
    createdAt: row.createdAt.toISOString(),
    editedAt: iso(row.editedAt),
    editedBy: editedByRef(row),
    unread: extras.state === null ? null : (state?.unread ?? false),
    following: extras.state === null ? null : (state?.following ?? false),
    canManage: manageDecision(actor, project, row).allowed,
    screenshot: screenshotOf(row, extras.publicUrl),
  };
}

export function toCommentDetail(
  actor: Actor,
  project: ProjectRow,
  row: CommentView,
  extras: Extras,
): CommentDetail {
  const sees = seesDiagnostics(actor, project, row);
  return {
    ...toComment(actor, project, row, extras),
    userAgent: sees ? row.userAgent : null,
    consoleLogs: row.consoleLogs as ConsoleEntry[],
    metadata: sees ? (row.metadata as Record<string, MetadataValue>) : {},
  };
}

export function toReply(actor: Actor, project: ProjectRow, row: ReplyView, extras: Extras): Reply {
  return {
    id: row.id,
    commentId: row.commentId,
    author: principalRef(row.authorType, row.authorId, row.authorName, row.authorUserName),
    body: row.body,
    mentions: extras.mentions.get(`${row.commentId}:${row.id}`) ?? [],
    createdAt: row.createdAt.toISOString(),
    editedAt: iso(row.editedAt),
    editedBy: editedByRef(row),
    canManage: manageDecision(actor, project, row).allowed,
  };
}
