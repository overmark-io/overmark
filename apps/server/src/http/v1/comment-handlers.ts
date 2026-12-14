import { schema } from "@overmark/db";
import {
  type Action,
  ApiError,
  type CreateCommentBody,
  can,
  type Decision,
  inboxCountsQuery,
  inboxQuery,
  type ListCommentsQuery,
  listCommentsQuery,
  type MarkReadBody,
  type Person,
  peopleQuery,
  type UpdateCommentBody,
  type widgetListQuery,
} from "@overmark/shared";
import { and, eq } from "drizzle-orm";
import type { Context } from "hono";
import type { z } from "zod";
import { type Authorized, callerFor } from "../../permissions/authorize";
import { refusal } from "../../permissions/recheck";
import { type LoadedProject, loadProject } from "../../services/access";
import { type LoadedThread, loadThread, manageDecision } from "../../services/comments/access";
import * as comments from "../../services/comments/comments";
import { followThread, unfollowThread } from "../../services/comments/follow";
import * as inbox from "../../services/comments/inbox";
import { listPeople } from "../../services/comments/people";
import { markRead } from "../../services/comments/read";
import * as replies from "../../services/comments/replies";
import { parseQuery, type V1Env, type Who } from "../middleware";
import type { V1Deps } from "./context";

// The comment handlers (comments design §8.2), written once. The `…Core` functions return data
// and are shared with the MCP tools (MCP design §2.4); the Hono handlers only wrap them. `comments.ts` (REST), `inbox.ts`
// and `widget.ts` only map paths, resolve the actor (`write()` first for writes, so the body has
// arrived before anyone is authorized) and build `ctx`. With a non-null `ctx.project` (the
// widget's), a thread of another project is 404.

export interface CommentCtx {
  w: Who;
  /** The project the request is bound to (widget), or null (REST thread routes). */
  project: LoadedProject | null;
}

/** Context with a project: project-level routes. */
export interface ProjectCtx extends CommentCtx {
  project: LoadedProject;
}

type C = Context<V1Env>;

type PeopleQuery = z.output<typeof peopleQuery>;

function principalKey(w: Who): string | null {
  switch (w.actor.type) {
    case "user":
      return `user:${w.actor.userId}`;
    case "guest":
      return `guest:${w.actor.guestId}`;
    case "api_key":
      return `api_key:${w.actor.keyId}`;
    case "anonymous":
      return null;
  }
}

function requireActor(w: Who): void {
  if (w.actor.type === "anonymous") {
    throw new ApiError("unauthenticated", "Sign in or send an API key.");
  }
}

/**
 * `commentWrite` / `commentRead` per principal; API keys have their own per-key limit. Counted
 * before the work, so failed attempts are bounded per principal (and per address on the widget).
 */
function limit(deps: V1Deps, w: Who, bucket: "commentWrite" | "commentRead"): void {
  const key = principalKey(w);
  if (key === null || w.actor.type === "api_key") return;
  deps.limiter.hit(bucket, key);
}

/**
 * A comment or reply by a public guest counts against its project's `publicWritesProject` once
 * it has been written (review L1): refused writes, unknown threads and validation errors do not
 * use up the budget real visitors share. In-memory, so it runs inside the write's transaction
 * (`onWritten`) and a 429 rolls that write back.
 */
function publicWriteBudget(deps: V1Deps, w: Who): (() => void) | undefined {
  if (w.actor.type !== "guest" || !w.actor.selfRegistered) return undefined;
  const projectId = w.actor.projectId;
  return () => deps.limiter.hit("publicWritesProject", projectId);
}

/**
 * The route-level decision on a resource the actor has been shown: refusal by reason, the
 * instance admin's step into a foreign organization noted as `authorize` does.
 */
async function allowed(
  deps: V1Deps,
  w: Who,
  decision: Decision,
  organizationId: string,
  action: Action,
): Promise<Authorized> {
  if (!decision.allowed) throw refusal(decision.reason);
  const caller = callerFor(w, decision, deps.config.billing);
  if (decision.via === "instance" && w.actor.type === "user") {
    await deps.instanceAccess.note(deps.db, caller, organizationId, action);
  }
  return { decision, caller };
}

function onProject(deps: V1Deps, ctx: ProjectCtx, action: Action) {
  return allowed(
    deps,
    ctx.w,
    can(ctx.w.actor, action, ctx.project.resource),
    ctx.project.row.organizationId,
    action,
  );
}

async function thread(deps: V1Deps, ctx: CommentCtx, commentId: string): Promise<LoadedThread> {
  requireActor(ctx.w);
  return loadThread(deps.db, ctx.w.actor, commentId, ctx.project?.row.id);
}

const ids = (t: LoadedThread) => ({ projectId: t.project.row.id, commentId: t.comment.id });

/**
 * The list of `listCommentsQuery` (REST, MCP). `query` is read after the decision, so a caller
 * without access is refused before their query is validated.
 */
export async function listCommentsCore(
  deps: V1Deps,
  ctx: ProjectCtx,
  query: () => ListCommentsQuery,
): Promise<comments.CommentPage> {
  await onProject(deps, ctx, "comment.read");
  limit(deps, ctx.w, "commentRead");
  const q = query();
  if (q.q !== undefined) {
    deps.limiter.hit("commentSearch", principalKey(ctx.w) as string);
  }
  return comments.list(deps.db, ctx.w.actor, ctx.project, q, deps.config.publicUrl);
}

export async function listComments(
  c: C,
  deps: V1Deps,
  ctx: ProjectCtx,
  schema: typeof listCommentsQuery | typeof widgetListQuery = listCommentsQuery,
) {
  const { items, nextCursor } = await listCommentsCore(deps, ctx, () => parseQuery(c, schema));
  return c.json({ items, nextCursor });
}

export async function commentCounts(c: C, deps: V1Deps, ctx: ProjectCtx) {
  await onProject(deps, ctx, "comment.read");
  limit(deps, ctx.w, "commentRead");
  return c.json(await comments.counts(deps.db, ctx.w.actor, ctx.project));
}

export async function createComment(c: C, deps: V1Deps, ctx: ProjectCtx, body: CreateCommentBody) {
  const { caller } = await onProject(deps, ctx, "comment.create");
  limit(deps, ctx.w, "commentWrite");
  const comment = await comments.create(
    { ...deps, onWritten: publicWriteBudget(deps, ctx.w) },
    caller,
    { organizationId: ctx.project.row.organizationId, projectId: ctx.project.row.id },
    body,
  );
  return c.json({ comment }, 201);
}

/** One visible thread with its replies (REST, MCP); `thread` for callers that need its project. */
export async function getCommentCore(deps: V1Deps, ctx: CommentCtx, commentId: string) {
  requireActor(ctx.w);
  limit(deps, ctx.w, "commentRead");
  const t = await thread(deps, ctx, commentId);
  await allowed(
    deps,
    ctx.w,
    can(ctx.w.actor, "comment.read", t.project.resource),
    t.project.row.organizationId,
    "comment.read",
  );
  return {
    ...(await comments.get(deps.db, ctx.w.actor, t, deps.config.publicUrl)),
    thread: t,
  };
}

export async function getComment(c: C, deps: V1Deps, ctx: CommentCtx, commentId: string) {
  const { thread: _thread, ...data } = await getCommentCore(deps, ctx, commentId);
  return c.json(data);
}

async function manage(
  deps: V1Deps,
  ctx: CommentCtx,
  t: LoadedThread,
  row: { authorType: string; authorId: string } = t.comment,
) {
  return allowed(
    deps,
    ctx.w,
    manageDecision(ctx.w.actor, t.project.row, row),
    t.project.row.organizationId,
    "comment.moderate",
  );
}

/** A visible thread the caller may manage (author or moderator), for `removeScreenshot`. */
export async function threadForManage(deps: V1Deps, ctx: CommentCtx, commentId: string) {
  requireActor(ctx.w);
  limit(deps, ctx.w, "commentWrite");
  const t = await thread(deps, ctx, commentId);
  const { caller } = await manage(deps, ctx, t);
  return { thread: t, caller };
}

export async function updateCommentCore(
  deps: V1Deps,
  ctx: CommentCtx,
  commentId: string,
  body: UpdateCommentBody,
) {
  requireActor(ctx.w);
  limit(deps, ctx.w, "commentWrite");
  const t = await thread(deps, ctx, commentId);
  const { caller } = await manage(deps, ctx, t);
  return comments.update(deps, caller, ids(t), body);
}

export async function updateComment(
  c: C,
  deps: V1Deps,
  ctx: CommentCtx,
  commentId: string,
  body: UpdateCommentBody,
) {
  return c.json({ comment: await updateCommentCore(deps, ctx, commentId, body) });
}

export async function deleteComment(c: C, deps: V1Deps, ctx: CommentCtx, commentId: string) {
  requireActor(ctx.w);
  limit(deps, ctx.w, "commentWrite");
  const t = await thread(deps, ctx, commentId);
  const { caller } = await manage(deps, ctx, t);
  await comments.remove(deps, caller, ids(t));
  return c.body(null, 204);
}

export async function createReplyCore(
  deps: V1Deps,
  ctx: CommentCtx,
  commentId: string,
  body: string,
) {
  requireActor(ctx.w);
  limit(deps, ctx.w, "commentWrite");
  const t = await thread(deps, ctx, commentId);
  const { caller } = await allowed(
    deps,
    ctx.w,
    can(ctx.w.actor, "comment.create", t.project.resource),
    t.project.row.organizationId,
    "comment.create",
  );
  const written = { ...deps, onWritten: publicWriteBudget(deps, ctx.w) };
  return replies.create(written, caller, ids(t), body);
}

export async function createReply(
  c: C,
  deps: V1Deps,
  ctx: CommentCtx,
  commentId: string,
  body: string,
) {
  return c.json(await createReplyCore(deps, ctx, commentId, body), 201);
}

/** The reply under the thread, by both ids; else 404. */
async function replyOf(deps: V1Deps, t: LoadedThread, replyId: string) {
  const { commentReply } = schema;
  const [row] = await deps.db
    .select({
      id: commentReply.id,
      authorType: commentReply.authorType,
      authorId: commentReply.authorId,
    })
    .from(commentReply)
    .where(and(eq(commentReply.id, replyId), eq(commentReply.commentId, t.comment.id)));
  if (!row) throw new ApiError("not_found", "No such reply.");
  return row;
}

export async function updateReply(
  c: C,
  deps: V1Deps,
  ctx: CommentCtx,
  commentId: string,
  replyId: string,
  body: string,
) {
  requireActor(ctx.w);
  limit(deps, ctx.w, "commentWrite");
  const t = await thread(deps, ctx, commentId);
  const { caller } = await manage(deps, ctx, t, await replyOf(deps, t, replyId));
  return c.json(await replies.update(deps, caller, { ...ids(t), replyId }, body));
}

export async function deleteReply(
  c: C,
  deps: V1Deps,
  ctx: CommentCtx,
  commentId: string,
  replyId: string,
) {
  requireActor(ctx.w);
  limit(deps, ctx.w, "commentWrite");
  const t = await thread(deps, ctx, commentId);
  const { caller } = await manage(deps, ctx, t, await replyOf(deps, t, replyId));
  await replies.remove(deps, caller, { ...ids(t), replyId });
  return c.body(null, 204);
}

/** People of `peopleQuery` (REST, MCP); `query` is read after the decision. */
export async function peopleCore(
  deps: V1Deps,
  ctx: ProjectCtx,
  query: () => PeopleQuery,
): Promise<{ people: Person[] }> {
  await onProject(deps, ctx, "project.people.read");
  limit(deps, ctx.w, "commentRead");
  const { id, ...rest } = query();
  return {
    people: await listPeople(deps.db, ctx.w.actor, ctx.project.row, {
      ...rest,
      ...(id ? { only: [id] } : {}),
    }),
  };
}

export async function people(c: C, deps: V1Deps, ctx: ProjectCtx) {
  return c.json(await peopleCore(deps, ctx, () => parseQuery(c, peopleQuery)));
}

/** Follow, unfollow and mark read: `comment.follow` on a visible thread (keys: 403). */
async function onThreadState(deps: V1Deps, ctx: CommentCtx, commentId: string) {
  requireActor(ctx.w);
  limit(deps, ctx.w, "commentWrite");
  const t = await thread(deps, ctx, commentId);
  const { caller } = await allowed(
    deps,
    ctx.w,
    can(ctx.w.actor, "comment.follow", t.project.resource),
    t.project.row.organizationId,
    "comment.follow",
  );
  return { t, caller };
}

export async function follow(c: C, deps: V1Deps, ctx: CommentCtx, commentId: string) {
  const { t, caller } = await onThreadState(deps, ctx, commentId);
  return c.json(await followThread(deps.db, caller, ids(t)));
}

export async function unfollow(c: C, deps: V1Deps, ctx: CommentCtx, commentId: string) {
  const { t, caller } = await onThreadState(deps, ctx, commentId);
  return c.json(await unfollowThread(deps.db, caller, ids(t)));
}

export async function read(
  c: C,
  deps: V1Deps,
  ctx: CommentCtx,
  commentId: string,
  body: MarkReadBody,
) {
  const { t, caller } = await onThreadState(deps, ctx, commentId);
  return c.json(await markRead(deps.db, caller, ids(t), body.upTo));
}

/**
 * The project an inbox request covers: the widget's (where `projectId` is refused), the REST
 * `?projectId` loaded through the actor's access, or null for every project. On one project the
 * actor must pass `comment.follow` (API keys: 403).
 */
async function inboxProject(
  deps: V1Deps,
  ctx: CommentCtx,
  projectId: string | undefined,
): Promise<LoadedProject | null> {
  if (ctx.project !== null && projectId !== undefined) {
    throw new ApiError("validation", "The widget inbox is always this project's.", {
      issues: [{ path: ["projectId"], message: "not allowed here" }],
    });
  }
  const p =
    ctx.project ??
    (projectId === undefined ? null : await loadProject(deps.db, ctx.w.actor, projectId));
  if (p !== null) {
    await allowed(
      deps,
      ctx.w,
      can(ctx.w.actor, "comment.follow", p.resource),
      p.row.organizationId,
      "comment.follow",
    );
  } else {
    inbox.inboxPerson(ctx.w.actor);
  }
  return p;
}

export async function inboxList(c: C, deps: V1Deps, ctx: CommentCtx) {
  requireActor(ctx.w);
  const query = parseQuery(c, inboxQuery);
  const p = await inboxProject(deps, ctx, query.projectId);
  limit(deps, ctx.w, "commentRead");
  return c.json(
    await inbox.list(deps.db, ctx.w.actor, p?.row ?? null, query, deps.config.publicUrl),
  );
}

export async function inboxCounts(c: C, deps: V1Deps, ctx: CommentCtx) {
  requireActor(ctx.w);
  const query = parseQuery(c, inboxCountsQuery);
  const p = await inboxProject(deps, ctx, query.projectId);
  limit(deps, ctx.w, "commentRead");
  return c.json(await inbox.counts(deps.db, ctx.w.actor, p?.row ?? null));
}
