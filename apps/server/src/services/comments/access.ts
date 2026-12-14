import { type DbOrTx, schema } from "@overmark/db";
import { type Actor, ApiError, can, type Decision, type Resource } from "@overmark/shared";
import { and, eq, sql } from "drizzle-orm";
import { recheckActor, refusal } from "../../permissions/recheck";
import { assertWritable } from "../../plans";
import { type LoadedProject, type ProjectRow, projectAccess, projectResource } from "../access";
import type { Caller } from "../audit";
import { principalOfCaller } from "./principal";
import { type CommentView, commentQuery } from "./serialize";
import { commentScope, type Principal, principalOf, visibleComments } from "./visibility";

// Reaching a thread (comments design §3, §4.1, §5.2). Reads go through `loadThread`; every write
// on an existing thread starts with `openThread` inside its transaction. Visibility (404) is
// always decided before permission (403), so a hidden thread cannot be told from a missing one.

const { comment, commentReply, mention, organization, project } = schema;

export type CommentRow = typeof comment.$inferSelect;
export type ReplyRow = typeof commentReply.$inferSelect;

/** The one answer for a thread that does not exist and one the principal may not see. */
export const noSuchComment = () => new ApiError("not_found", "No such comment.");
const noSuchReply = () => new ApiError("not_found", "No such reply.");

type AuthorColumns = { authorType: string; authorId: string };

/** The permission resource of a comment or reply: its project plus who wrote it. */
export function commentResource(
  projectRow: ProjectRow,
  row: AuthorColumns,
): Resource & { type: "comment" } {
  const p = projectResource(projectRow);
  return {
    type: "comment",
    organizationId: p.organizationId,
    projectId: p.projectId,
    reporterVisibility: p.reporterVisibility,
    authorUserId: row.authorType === "user" ? row.authorId : null,
    authorGuestId: row.authorType === "guest" ? row.authorId : null,
  };
}

/**
 * "Own, else moderate": `comment.manage.own` on the row's author; when refused,
 * `comment.moderate` on the project, whose reason a refusal reports. A key-authored row has
 * no author ids, so only `comment.moderate` passes. A decision that passes only as instance
 * admin is the last resort (dashboard review M6): an instance admin whose own organization or
 * project role allows moderating is recorded with that role, and no `instance.access` row is
 * written for their own organization.
 */
export function manageDecision(actor: Actor, projectRow: ProjectRow, row: AuthorColumns): Decision {
  const own = can(actor, "comment.manage.own", commentResource(projectRow, row));
  if (own.allowed && own.via !== "instance") return own;
  const moderate = can(actor, "comment.moderate", projectResource(projectRow));
  if (moderate.allowed && moderate.via !== "instance") return moderate;
  return own.allowed ? own : moderate;
}

export interface LoadedThread {
  project: LoadedProject;
  comment: CommentView;
}

/**
 * One thread as `actor` may see it. Query 1: its project through the actor's access. Query 2:
 * the comment within `visibleComments`. Either empty → 404 "No such comment.". With
 * `withinProject` (the widget's project), a thread of another project is 404 as well.
 */
export async function loadThread(
  db: DbOrTx,
  actor: Actor,
  commentId: string,
  withinProject?: string,
): Promise<LoadedThread> {
  const me = principalOf(actor);
  if (me === null) throw new ApiError("unauthenticated", "Sign in or send an API key.");
  const [found] = await db
    .select({ row: project, organizationName: organization.name })
    .from(comment)
    .innerJoin(project, eq(project.id, comment.projectId))
    .innerJoin(organization, eq(organization.id, project.organizationId))
    .where(
      and(
        eq(comment.id, commentId),
        projectAccess(actor),
        withinProject === undefined ? undefined : eq(project.id, withinProject),
      ),
    );
  if (!found) throw noSuchComment();
  const scope = commentScope(actor, [found.row]);
  const [row] = await commentQuery(db).where(
    and(eq(comment.id, commentId), eq(comment.projectId, found.row.id), visibleComments(me, scope)),
  );
  if (!row) throw noSuchComment();
  return {
    project: { ...found, resource: projectResource(found.row) },
    comment: row,
  };
}

export type ThreadAction = "manage" | "comment.create" | "comment.follow";

export interface OpenThreadOptions {
  /** For a reply edit or delete: the reply, locked after the comment. */
  replyId?: string;
  operation?: "delete" | "read";
  /**
   * Users whose membership rows must not change until commit (an assignee): locked `FOR SHARE`
   * together with the caller's, in the fixed order.
   */
  lockUsers?: string[];
}

export interface OpenThread {
  project: ProjectRow;
  comment: CommentRow;
  reply: ReplyRow | null;
  /** The caller's roles as locked in this transaction. */
  actor: Actor;
  me: Principal;
  decision: Extract<Decision, { allowed: true }>;
}

/** Whether `me` sees `row` without `comment.read.all`: author, assignee or mentioned. */
async function ownsThread(tx: DbOrTx, me: Principal, row: CommentRow): Promise<boolean> {
  if (row.authorType === me.type && row.authorId === me.id) return true;
  if (me.type === "user" && row.assigneeUserId === me.id) return true;
  const [m] = await tx
    .select({ one: sql<number>`1` })
    .from(mention)
    .where(
      and(
        eq(mention.commentId, row.id),
        eq(mention.personType, me.type),
        eq(mention.personId, me.id),
      ),
    )
    .limit(1);
  return m !== undefined;
}

/**
 * The write preamble (§5.2), in lock order: the project `FOR SHARE` (settings changes and
 * project deletion take it `FOR UPDATE`), the comment `FOR UPDATE`, the reply `FOR UPDATE`, then
 * the caller's membership rows inside the re-check. Then visibility (404), then the action
 * (403). Throws 401 for a revoked guest token or a deleted key.
 */
export async function openThread(
  tx: DbOrTx,
  by: Caller,
  ids: { projectId: string; commentId: string },
  action: ThreadAction,
  options: OpenThreadOptions = {},
): Promise<OpenThread> {
  const me = principalOfCaller(by);
  const [projectRow] = await tx
    .select()
    .from(project)
    .where(eq(project.id, ids.projectId))
    .for("share");
  if (!projectRow) throw noSuchComment();
  const [row] = await tx
    .select()
    .from(comment)
    .where(and(eq(comment.id, ids.commentId), eq(comment.projectId, projectRow.id)))
    .for("update");
  if (!row) throw noSuchComment();
  let reply: ReplyRow | null = null;
  if (options.replyId !== undefined) {
    const [r] = await tx
      .select()
      .from(commentReply)
      .where(and(eq(commentReply.id, options.replyId), eq(commentReply.commentId, row.id)))
      .for("update");
    reply = r ?? null;
  }

  const resource = projectResource(projectRow);
  const others = options.lockUsers ?? [];
  const actor = await recheckActor(tx, by, resource, { others, shareOthers: true });
  // Visibility first: a principal who cannot read the thread gets the answer for a missing one.
  const read = can(actor, "comment.read", resource);
  if (!read.allowed) {
    throw read.reason === "not_found" ? noSuchComment() : refusal(read.reason);
  }
  const all = can(actor, "comment.read.all", resource).allowed;
  if (!all && !(await ownsThread(tx, me, row))) throw noSuchComment();
  if (options.replyId !== undefined && reply === null) throw noSuchReply();

  let decision: Decision;
  if (action === "manage") decision = manageDecision(actor, projectRow, reply ?? row);
  else decision = can(actor, action, resource);
  if (!decision.allowed) throw refusal(decision.reason);
  if (by.billing && !options.operation)
    await assertWritable(
      tx,
      projectRow.organizationId,
      action === "manage" ? "comment.moderate" : action,
      by.billing,
    );
  return { project: projectRow, comment: row, reply, actor, me, decision };
}
