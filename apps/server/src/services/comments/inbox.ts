import { type DbOrTx, schema } from "@overmark/db";
import {
  type Actor,
  ApiError,
  type Comment,
  can,
  INBOX_COUNT_CAP,
  type InboxCounts,
  type InboxList,
} from "@overmark/shared";
import { and, desc, inArray, type SQL, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { listAccessibleProjects, type ProjectRow, projectResource } from "../access";
import { afterCursor, encodeCursor } from "../cursor";
import type { PersonRef } from "./principal";
import { commentQuery, loadExtras, toComment } from "./serialize";
import { commentScope, principalOf, type Scope, visibleComments } from "./visibility";

// The inbox (comments design §7): Mine (written by or assigned to me), Following and Mentions,
// for one project (widget, or `?projectId`) or every project of the person. Every list and count
// puts `visibleComments` in the same statement, so a follower or mention row on a thread that is
// no longer visible contributes nothing.

const { comment, commentFollower, commentRead, mention } = schema;

type Person = PersonRef;

const listed = alias(comment, "listed");

/** The person an inbox belongs to; API keys have none (403). */
export function inboxPerson(actor: Actor): Person {
  const me = principalOf(actor);
  if (me === null) throw new ApiError("unauthenticated", "Sign in or send an API key.");
  if (me.type === "api_key") {
    throw new ApiError("forbidden", "You do not have permission to do this.");
  }
  return { type: me.type, id: me.id };
}

/**
 * The projects an inbox covers, partitioned as `visibleComments` wants them, limited to those
 * where the actor passes `comment.follow`. With `project`, only that one. Without, every project
 * the actor reaches; the instance admin's inbox covers only their own memberships (C6).
 */
export async function inboxScope(
  db: DbOrTx,
  actor: Actor,
  project: ProjectRow | null,
): Promise<{ scope: Scope; projects: Map<string, ProjectRow> }> {
  const own: Actor = actor.type === "user" ? { ...actor, isInstanceAdmin: false } : actor;
  const rows = project ? [project] : await listAccessibleProjects(db, own);
  const usable = rows.filter((row) => can(own, "comment.follow", projectResource(row)).allowed);
  return {
    scope: commentScope(own, usable),
    projects: new Map(usable.map((row) => [row.id, row])),
  };
}

/**
 * The ids of a list's threads, read from the index that holds them: `comment_author_activity_idx`
 * and `comment_assignee_idx` (Mine), the `comment_follower` key (Following), `mention_person_idx`
 * (Mentions). Statements join these to `comment` instead of testing every comment with an `OR`
 * of `EXISTS`, so a person with little in their inbox costs a few index probes (review M3).
 */
function listIds(list: InboxList, me: Person): SQL {
  switch (list) {
    case "mine": {
      const authored = sql`select ${listed.id} from ${comment} ${listed} where ${listed.authorType} = ${me.type} and ${listed.authorId} = ${me.id}`;
      return me.type === "user"
        ? sql`${authored} union all select ${listed.id} from ${comment} ${listed} where ${listed.assigneeUserId} = ${me.id}`
        : authored;
    }
    case "following":
      return sql`select ${commentFollower.commentId} from ${commentFollower} where ${commentFollower.personType} = ${me.type} and ${commentFollower.personId} = ${me.id}`;
    case "mentions":
      return sql`select ${mention.commentId} from ${mention} where ${mention.personType} = ${me.type} and ${mention.personId} = ${me.id}`;
  }
}

function inList(ids: SQL): SQL {
  return sql`${comment.id} in (${ids})`;
}

function unreadCondition(me: Person): SQL {
  return sql`${comment.lastActivityAt} > coalesce((select ${commentRead.lastReadAt} from ${commentRead} where ${commentRead.commentId} = ${comment.id} and ${commentRead.personType} = ${me.type} and ${commentRead.personId} = ${me.id}), '-infinity'::timestamptz)`;
}

function scoped(scope: Scope): SQL {
  const ids = [...scope.all, ...scope.own];
  return ids.length === 0 ? sql`false` : inArray(comment.projectId, ids);
}

export interface InboxPage {
  items: Comment[];
  nextCursor: string | null;
}

/** One page of a list, newest activity first (`last_activity_at`, `id`). */
export async function list(
  db: DbOrTx,
  actor: Actor,
  project: ProjectRow | null,
  query: { list: InboxList; unread?: "true"; cursor?: string; limit?: number },
  publicUrl: string,
): Promise<InboxPage> {
  const me = inboxPerson(actor);
  const { scope, projects } = await inboxScope(db, actor, project);
  const limit = query.limit ?? 50;
  const conditions: SQL[] = [
    scoped(scope),
    visibleComments(me, scope),
    inList(listIds(query.list, me)),
  ];
  if (query.unread === "true") conditions.push(unreadCondition(me));
  if (query.cursor) conditions.push(afterCursor(comment.lastActivityAt, comment.id, query.cursor));
  const rows = await commentQuery(db)
    .where(and(...conditions))
    .orderBy(desc(comment.lastActivityAt), desc(comment.id))
    .limit(limit + 1);
  const items = rows.slice(0, limit);
  const last = items[items.length - 1];
  const extras = await loadExtras(db, actor, items, [...projects.values()], publicUrl);
  return {
    items: items.flatMap((row) => {
      const p = projects.get(row.projectId);
      return p ? [toComment(actor, p, row, extras)] : [];
    }),
    nextCursor:
      rows.length > limit && last
        ? encodeCursor({ at: last.lastActivityAtExact, id: last.id })
        : null,
  };
}

/** Unread threads per list and over their union, each counted up to 100. */
export async function counts(
  db: DbOrTx,
  actor: Actor,
  project: ProjectRow | null,
): Promise<InboxCounts> {
  const me = inboxPerson(actor);
  const { scope } = await inboxScope(db, actor, project);
  const base = (extra: SQL) =>
    sql`(select count(*)::int from (select 1 from ${comment} where ${and(
      scoped(scope),
      visibleComments(me, scope),
      unreadCondition(me),
      extra,
    )} limit ${INBOX_COUNT_CAP}) t)`;
  const lists = (["mine", "following", "mentions"] as const).map((l) => listIds(l, me));
  const [mine, following, mentions] = lists as [SQL, SQL, SQL];
  const [row] = await db.execute<Record<keyof InboxCounts, number>>(sql`select
    ${base(inList(mine))} as mine,
    ${base(inList(following))} as following,
    ${base(inList(mentions))} as mentions,
    ${base(inList(sql.join(lists, sql` union all `)))} as total`);
  return {
    mine: Number(row?.mine ?? 0),
    following: Number(row?.following ?? 0),
    mentions: Number(row?.mentions ?? 0),
    total: Number(row?.total ?? 0),
  };
}
