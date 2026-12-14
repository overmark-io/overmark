import { type Db, type DbOrTx, newId, schema, type Tx } from "@overmark/db";
import {
  type Actor,
  ApiError,
  type Comment,
  type CommentCounts,
  type CommentDetail,
  type CreateCommentBody,
  can,
  type ListCommentsQuery,
  normalizePageUrl,
  originAllowed,
  parseProjectSettings,
  type Reply,
  type UpdateCommentBody,
} from "@overmark/shared";
import { and, asc, count, desc, eq, inArray, isNull, type SQL, sql } from "drizzle-orm";
import type { Config } from "../../config";
import type { Events } from "../../events";
import type { Limiter } from "../../http/rate-limit";
import { recheckActor, refusal } from "../../permissions/recheck";
import type { Plans } from "../../plans";
import { assertWritable } from "../../plans";
import { type LoadedProject, type ProjectRow, projectResource } from "../access";
import { type Caller, record } from "../audit";
import { afterCursor, encodeCursor } from "../cursor";
import { type CommentRow, type LoadedThread, noSuchComment, openThread } from "./access";
import { recordChange } from "./changes";
import { validateMentions } from "./mentions";
import { assertAssignable, escapeLike, isPublicGuest } from "./people";
import { attribution, principalOfCaller } from "./principal";
import {
  type CommentView,
  commentQuery,
  loadExtras,
  replyQuery,
  toComment,
  toCommentDetail,
  toReply,
} from "./serialize";
import { commentScope, type Principal, principalOf, visibleComments } from "./visibility";

// Comments (comments design §5, §8). Routes load the project or thread through the actor's
// access first; every statement here still carries `project_id`, every list and count runs
// `visibleComments` in the statement itself, and every write re-checks inside its transaction.

const { attachment, comment, commentReply, project } = schema;

/** Statement timeout for a `q` search, in its own read transaction (§8.1). */
export const SEARCH_TIMEOUT_MS = 2000;

export interface CommentPage {
  items: Comment[];
  nextCursor: string | null;
  /**
   * `cursors[i]` continues after `items[i]`; never sent by REST. MCP keeps a prefix of the page
   * when it is too large for the agent and hands back the cursor of the last item it kept.
   */
  cursors: string[];
}

function pageUrlOrThrow(url: string) {
  const normalized = normalizePageUrl(url);
  if (!normalized) {
    throw new ApiError("validation", "The page URL is not a valid http(s) URL.", {
      issues: [{ path: ["url"], message: "invalid page URL" }],
    });
  }
  return normalized;
}

/** The filters of `listCommentsQuery`, each only narrowing the visible set. */
function listFilters(actor: Actor, query: ListCommentsQuery): SQL[] {
  const me = principalOf(actor);
  const conditions: SQL[] = [];
  if (query.status) conditions.push(inArray(comment.status, query.status));
  if (query.url !== undefined) {
    const page = pageUrlOrThrow(query.url);
    conditions.push(eq(comment.urlPath, page.path));
    if (query.match === "exact") conditions.push(eq(comment.urlQuery, page.query));
  }
  if (query.assignee !== undefined) {
    if (query.assignee === "none") conditions.push(isNull(comment.assigneeUserId));
    else if (query.assignee === "me") {
      conditions.push(me?.type === "user" ? eq(comment.assigneeUserId, me.id) : sql`false`);
    } else conditions.push(eq(comment.assigneeUserId, query.assignee));
  }
  if (query.author !== undefined) {
    const a = "me" in query.author ? me : query.author;
    if (a === null) conditions.push(sql`false`);
    else conditions.push(and(eq(comment.authorType, a.type), eq(comment.authorId, a.id)) as SQL);
  }
  if (query.since !== undefined) {
    conditions.push(sql`${comment.lastActivityAt} > ${query.since}::timestamptz`);
  }
  if (query.q !== undefined) {
    conditions.push(sql`${comment.body} ilike ${`%${escapeLike(query.q)}%`} escape '\\'`);
  }
  return conditions;
}

/** Runs `read` in a short read transaction with the search timeout when `search` is set. */
async function withSearchTimeout<T>(
  db: Db,
  search: boolean,
  read: (db: DbOrTx) => Promise<T>,
): Promise<T> {
  if (!search) return read(db);
  return db.transaction(
    async (tx) => {
      await tx.execute(sql.raw(`set local statement_timeout = ${SEARCH_TIMEOUT_MS}`));
      return read(tx);
    },
    { accessMode: "read only" },
  );
}

/** One page of a project's visible threads, newest first (`created_at`, `id`). */
export async function list(
  db: Db,
  actor: Actor,
  p: LoadedProject,
  query: ListCommentsQuery,
  publicUrl: string,
): Promise<CommentPage> {
  const me = principalOf(actor);
  if (me === null) throw new ApiError("unauthenticated", "Sign in or send an API key.");
  const limit = query.limit ?? 50;
  const exact = query.url !== undefined ? pageUrlOrThrow(query.url).query : null;
  const conditions = [
    eq(comment.projectId, p.row.id),
    visibleComments(me, commentScope(actor, [p.row])),
    ...listFilters(actor, query),
  ];
  if (query.cursor) conditions.push(afterCursor(comment.createdAt, comment.id, query.cursor));
  const rows = await withSearchTimeout(db, query.q !== undefined, (tx) =>
    commentQuery(tx)
      .where(and(...conditions))
      .orderBy(desc(comment.createdAt), desc(comment.id))
      .limit(limit + 1),
  );
  const items = rows.slice(0, limit);
  const last = items[items.length - 1];
  const extras = await loadExtras(db, actor, items, [p.row], publicUrl);
  return {
    items: items.map((row) => ({
      ...toComment(actor, p.row, row, extras),
      ...(exact === null ? {} : { exactPage: row.urlQuery === exact }),
    })),
    nextCursor:
      rows.length > limit && last ? encodeCursor({ at: last.createdAtExact, id: last.id }) : null,
    cursors: items.map((row) => encodeCursor({ at: row.createdAtExact, id: row.id })),
  };
}

/** Visible threads of the project by status. */
export async function counts(db: Db, actor: Actor, p: LoadedProject): Promise<CommentCounts> {
  const me = principalOf(actor);
  if (me === null) throw new ApiError("unauthenticated", "Sign in or send an API key.");
  const rows = await db
    .select({ status: comment.status, n: count() })
    .from(comment)
    .where(and(eq(comment.projectId, p.row.id), visibleComments(me, commentScope(actor, [p.row]))))
    .groupBy(comment.status);
  const by = new Map(rows.map((r) => [r.status, r.n]));
  return {
    open: by.get("open") ?? 0,
    inProgress: by.get("in_progress") ?? 0,
    resolved: by.get("resolved") ?? 0,
  };
}

/** One thread (loaded with `loadThread`) with all its replies, oldest first. */
export async function get(
  db: Db,
  actor: Actor,
  thread: LoadedThread,
  publicUrl: string,
): Promise<{ comment: CommentDetail; replies: Reply[] }> {
  const replies = await replyQuery(db)
    .where(eq(commentReply.commentId, thread.comment.id))
    .orderBy(asc(commentReply.createdAt), asc(commentReply.id));
  const extras = await loadExtras(db, actor, [thread.comment], [thread.project.row], publicUrl);
  return {
    comment: toCommentDetail(actor, thread.project.row, thread.comment, extras),
    replies: replies.map((r) => toReply(actor, thread.project.row, r, extras)),
  };
}

/** The thread as the response shows it, read through `tx` after a write. */
export async function viewOf(tx: DbOrTx, row: CommentRow): Promise<CommentView> {
  const [view] = await commentQuery(tx).where(
    and(eq(comment.id, row.id), eq(comment.projectId, row.projectId)),
  );
  if (!view) throw noSuchComment();
  return view;
}

/** What the comment and reply write services need. */
export interface CommentDeps {
  db: Db;
  events: Events;
  /** For the `mention` bucket: newly mentioned people per principal. */
  limiter: Limiter;
  /** `publicUrl` for the absolute screenshot URL in responses. */
  config: Pick<Config, "publicUrl">;
}

/** For creating a comment or reply. */
export interface WriteDeps extends CommentDeps {
  /**
   * Called inside the transaction once the row is written, before commit (a per-project budget
   * counted only for writes that succeed); a throw rolls the write back.
   */
  onWritten?: () => void;
}

export interface CreateDeps extends WriteDeps {
  plans: Plans;
}

/**
 * Charges the newly mentioned people of a body to the writer's `mention` bucket (cost = how
 * many). In-memory only, so it is safe inside the transaction; a 429 rolls the write back.
 */
export function chargeMentions(deps: CommentDeps, me: Principal, newly: number): void {
  if (newly > 0) deps.limiter.hit("mention", `${me.type}:${me.id}`, newly);
}

/**
 * Creates a thread. In one transaction: the project row (`FOR SHARE`, or `FOR UPDATE` when the
 * plan limits comments per project, to count without a race), the plan limit, then the
 * `comment.create` re-check on the caller's locked roles.
 */
export async function create(
  deps: CreateDeps,
  by: Caller,
  target: { organizationId: string; projectId: string },
  input: CreateCommentBody,
): Promise<CommentDetail> {
  const page = pageUrlOrThrow(input.url);
  return deps.db.transaction(async (tx) => {
    const max = (await deps.plans.getLimits(tx, target.organizationId)).commentsPerProject;
    const [projectRow] = await tx
      .select()
      .from(project)
      .where(
        and(eq(project.id, target.projectId), eq(project.organizationId, target.organizationId)),
      )
      .for(max === null ? "share" : "update");
    if (!projectRow) throw new ApiError("not_found", "No such project.");
    if (max !== null) {
      const [existing] = await tx
        .select({ n: count() })
        .from(comment)
        .where(eq(comment.projectId, projectRow.id));
      await deps.plans.assertWithin(
        tx,
        target.organizationId,
        "commentsPerProject",
        existing?.n ?? 0,
      );
    }
    const resource = projectResource(projectRow);
    const actor = await recheckActor(tx, by, resource);
    const decision = can(actor, "comment.create", resource);
    if (!decision.allowed) throw refusal(decision.reason);
    if (by.billing)
      await assertWritable(tx, projectRow.organizationId, "comment.create", by.billing);
    if (!originAllowed(projectRow.allowedDomains, page.origin)) {
      throw new ApiError("validation", "The page is not on one of this project's domains.", {
        issues: [{ path: ["url"], message: "not one of this project's domains" }],
      });
    }
    const me = principalOfCaller(by);
    const mentions = await validateMentions(tx, actor, projectRow, me, input.body);
    chargeMentions(deps, me, mentions.length);
    const upload = input.screenshot ? await claimableUpload(tx, projectRow, me, input) : null;
    const author = await attribution(tx, by);
    const [row] = await tx
      .insert(comment)
      .values({
        id: newId(),
        projectId: projectRow.id,
        authorType: author.type,
        authorId: author.id,
        authorName: author.name,
        body: input.body,
        url: page.url,
        urlPath: page.path,
        urlQuery: page.query,
        pageTitle: input.pageTitle ?? null,
        selector: input.anchor?.selector ?? null,
        xpath: input.anchor?.xpath ?? null,
        textSnippet: input.anchor?.textSnippet ?? null,
        offsetX: input.anchor?.offsetX ?? null,
        offsetY: input.anchor?.offsetY ?? null,
        viewportW: input.viewport?.w ?? null,
        viewportH: input.viewport?.h ?? null,
        dpr: input.viewport?.dpr ?? null,
        scrollX: input.viewport?.scrollX ?? null,
        scrollY: input.viewport?.scrollY ?? null,
        userAgent: input.userAgent ?? null,
        consoleLogs: input.consoleLogs ?? [],
        metadata: input.metadata ?? {},
        lastActivityAt: sql`clock_timestamp()`,
      })
      .returning();
    if (!row) throw new Error("comment insert returned nothing");
    if (upload && input.screenshot) {
      await tx
        .update(attachment)
        .set({
          commentId: row.id,
          attachedAt: sql`now()`,
          expiresAt: null,
          highlight: input.screenshot.highlight ?? null,
          point: input.screenshot.point ?? null,
        })
        .where(eq(attachment.id, upload));
    }
    const after = await recordChange(tx, deps, by, projectRow, {
      kind: "comment.created",
      comment: row,
    });
    deps.onWritten?.();
    return toCommentDetail(
      actor,
      projectRow,
      await viewOf(tx, after),
      await loadExtras(tx, actor, [after], [projectRow], deps.config.publicUrl),
    );
  });
}

/**
 * The upload a comment create claims (screenshots design §3.6), locked `FOR UPDATE` after the
 * project (lock order: project → comment → attachment). The same 400 for a missing, foreign,
 * other project's, expired or already claimed upload, so nothing can be probed; 403 when the
 * project's screenshots were switched off since the upload.
 */
async function claimableUpload(
  tx: Tx,
  projectRow: ProjectRow,
  me: Principal,
  input: CreateCommentBody,
): Promise<string> {
  const uploadId = input.screenshot?.uploadId ?? "";
  const [found] = await tx
    .select({ id: attachment.id })
    .from(attachment)
    .where(
      and(
        eq(attachment.id, uploadId),
        eq(attachment.projectId, projectRow.id),
        isNull(attachment.commentId),
        eq(attachment.uploaderType, me.type),
        eq(attachment.uploaderId, me.id),
        sql`${attachment.expiresAt} > now()`,
      ),
    )
    .for("update");
  if (!found) {
    throw new ApiError("validation", "Invalid request body.", {
      issues: [{ path: ["screenshot", "uploadId"], message: "upload not found or expired" }],
    });
  }
  if (!parseProjectSettings(projectRow.settings).capture.screenshots) {
    throw new ApiError("screenshots_off", "Screenshots are off for this project.");
  }
  return found.id;
}

/**
 * Removes a comment's screenshot without touching the comment (§3.7): "own, else moderate".
 * Someone else's screenshot is audited; the change reaches the event seam as `comment.updated`.
 * The trigger tombstones the file, which the GC worker deletes after commit.
 */
export async function removeScreenshot(
  deps: Pick<CommentDeps, "db" | "events">,
  by: Caller,
  ids: { projectId: string; commentId: string },
): Promise<void> {
  await deps.db.transaction(async (tx) => {
    const open = await openThread(tx, by, ids, "manage", { operation: "delete" });
    const row = open.comment;
    const removed = await tx
      .delete(attachment)
      .where(and(eq(attachment.commentId, row.id), eq(attachment.kind, "screenshot")))
      .returning({ id: attachment.id });
    if (removed.length === 0) {
      throw new ApiError("not_found", "This comment has no screenshot.");
    }
    if (!wroteIt(by, row)) {
      await record(tx, by, {
        action: "comment.screenshot_delete",
        organizationId: open.project.organizationId,
        projectId: open.project.id,
        targetType: "comment",
        targetId: row.id,
        meta: { commentId: row.id, authorType: row.authorType, authorId: row.authorId },
      });
    }
    await recordChange(tx, deps, by, open.project, {
      kind: "comment.updated",
      comment: row,
      fields: ["screenshot"],
    });
  });
}

/**
 * Body, status and assignee in one transaction, in that order (§8.2). Each part that changes
 * something records its change; a part equal to the current value changes nothing.
 */
export async function update(
  deps: CommentDeps,
  by: Caller,
  ids: { projectId: string; commentId: string },
  input: UpdateCommentBody,
): Promise<CommentDetail> {
  return deps.db.transaction(async (tx) => {
    const lockUsers = typeof input.assigneeId === "string" ? [input.assigneeId] : [];
    const open = await openThread(tx, by, ids, "manage", { lockUsers });
    let row = open.comment;

    if (input.body !== undefined && input.body !== row.body) {
      const added = await validateMentions(tx, open.actor, open.project, open.me, input.body, {
        commentId: row.id,
        replyId: null,
      });
      chargeMentions(deps, open.me, added.length);
      const editor = await attribution(tx, by);
      const [edited] = await tx
        .update(comment)
        .set({
          body: input.body,
          editedAt: sql`clock_timestamp()`,
          editedByType: editor.type,
          editedById: editor.id,
          editedByName: editor.name,
        })
        .where(and(eq(comment.id, row.id), eq(comment.projectId, row.projectId)))
        .returning();
      if (!edited) throw noSuchComment();
      if (!wroteIt(by, row)) {
        // Someone else's words changed: say who did it (review L2), never the text.
        await record(tx, by, {
          action: "comment.edit",
          organizationId: open.project.organizationId,
          projectId: open.project.id,
          targetType: "comment",
          targetId: row.id,
          meta: { commentId: row.id, authorType: row.authorType, authorId: row.authorId },
        });
      }
      row = await recordChange(tx, deps, by, open.project, {
        kind: "comment.updated",
        comment: edited,
        fields: ["body"],
      });
    }

    if (input.status !== undefined && input.status !== row.status) {
      const from = row.status as typeof input.status;
      const resolver = input.status === "resolved" ? await attribution(tx, by) : null;
      const [changed] = await tx
        .update(comment)
        .set({
          status: input.status,
          resolvedAt: resolver ? sql`clock_timestamp()` : null,
          resolvedByType: resolver?.type ?? null,
          resolvedById: resolver?.id ?? null,
          resolvedByName: resolver?.name ?? null,
        })
        .where(and(eq(comment.id, row.id), eq(comment.projectId, row.projectId)))
        .returning();
      if (!changed) throw noSuchComment();
      row = await recordChange(tx, deps, by, open.project, {
        kind: "comment.status_changed",
        comment: changed,
        from,
        to: input.status,
      });
    }

    if (input.assigneeId !== undefined && input.assigneeId !== row.assigneeUserId) {
      if (input.assigneeId !== null) {
        await assertAssignable(tx, open.actor, open.project, input.assigneeId);
      } else if (isPublicGuest(open.actor)) {
        // A public guest names nobody (§5.3) and leaves staff's assignment alone (review M1).
        throw new ApiError("forbidden", "Public visitors cannot change the assignee.");
      }
      const from = row.assigneeUserId;
      const [changed] = await tx
        .update(comment)
        .set({ assigneeUserId: input.assigneeId })
        .where(and(eq(comment.id, row.id), eq(comment.projectId, row.projectId)))
        .returning();
      if (!changed) throw noSuchComment();
      row = await recordChange(tx, deps, by, open.project, {
        kind: "comment.assigned",
        comment: changed,
        from,
        to: input.assigneeId,
        cause: "assign",
      });
    }

    return toCommentDetail(
      open.actor,
      open.project,
      await viewOf(tx, row),
      await loadExtras(tx, open.actor, [row], [open.project], deps.config.publicUrl),
    );
  });
}

/** Whether `by` wrote a row with these author columns. */
export function wroteIt(by: Caller, row: { authorType: string; authorId: string }): boolean {
  return row.authorType === by.type && row.authorId === by.id;
}

/**
 * Deletes the thread; replies and per-person rows go by cascade. Deleting someone else's comment,
 * or one that holds replies by other people, writes `comment.delete` to the audit log with the
 * number of those replies (never a body; review L3). A public guest cannot delete a thread that
 * holds replies by others (403): their visit should not erase the team's answers.
 */
export async function remove(
  deps: Pick<CommentDeps, "db" | "events">,
  by: Caller,
  ids: { projectId: string; commentId: string },
): Promise<void> {
  await deps.db.transaction(async (tx) => {
    const open = await openThread(tx, by, ids, "manage", { operation: "delete" });
    const row = open.comment;
    const [others] = await tx
      .select({ n: count() })
      .from(commentReply)
      .where(
        and(
          eq(commentReply.commentId, row.id),
          sql`(${commentReply.authorType}, ${commentReply.authorId}) <> (${row.authorType}, ${row.authorId})`,
        ),
      );
    const repliesByOthers = others?.n ?? 0;
    if (repliesByOthers > 0 && isPublicGuest(open.actor)) {
      throw new ApiError(
        "forbidden",
        "This thread has replies from other people; ask the team to delete it.",
      );
    }
    await recordChange(tx, deps, by, open.project, { kind: "comment.deleted", comment: row });
    await tx
      .delete(comment)
      .where(and(eq(comment.id, row.id), eq(comment.projectId, row.projectId)));
    if (!wroteIt(by, row) || repliesByOthers > 0) {
      await record(tx, by, {
        action: "comment.delete",
        organizationId: open.project.organizationId,
        projectId: open.project.id,
        targetType: "comment",
        targetId: row.id,
        meta: {
          commentId: row.id,
          authorType: row.authorType,
          authorId: row.authorId,
          replyCount: row.replyCount,
          repliesByOthers,
        },
      });
    }
  });
}
