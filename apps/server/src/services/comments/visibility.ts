import { schema } from "@overmark/db";
import { type Actor, can } from "@overmark/shared";
import { inArray, or, type SQL, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { type ProjectRow, projectResource } from "../access";

// Which threads a principal sees (comments design §3). Nothing else decides it: every reader of
// `comment` puts `visibleComments` in the same statement as its other conditions, and the
// project partition comes from `can()` only, so the reporter-visibility setting is interpreted
// in one place.

const { comment, mention } = schema;

export type Principal = { type: "user" | "guest" | "api_key"; id: string };

/** Project ids: threads of `all` are visible whole; of `own`, only the principal's own. */
export interface Scope {
  all: string[];
  own: string[];
}

/** The principal an actor writes and reads as; null for anonymous. */
export function principalOf(actor: Actor): Principal | null {
  switch (actor.type) {
    case "user":
      return { type: "user", id: actor.userId };
    case "guest":
      return { type: "guest", id: actor.guestId };
    case "api_key":
      return { type: "api_key", id: actor.keyId };
    case "anonymous":
      return null;
  }
}

/** Partitions the projects the actor can reach, using `can()` only. */
export function commentScope(actor: Actor, projects: readonly ProjectRow[]): Scope {
  const scope: Scope = { all: [], own: [] };
  for (const row of projects) {
    const resource = projectResource(row);
    if (!can(actor, "comment.read", resource).allowed) continue;
    if (can(actor, "comment.read.all", resource).allowed) scope.all.push(row.id);
    else scope.own.push(row.id);
  }
  return scope;
}

const ownComment = alias(comment, "own_comment");

/**
 * Ids of the threads in `projects` that `me` wrote, is assigned or is mentioned in, read from
 * the three indexes that hold them (`comment_author_activity_idx`, `comment_assignee_idx`,
 * `mention_person_idx`). A union of small indexed sets, so a reader with little or nothing of
 * their own never makes the statement walk the project (comments review M3).
 */
function ownThreadIds(me: Principal, projects: string[]): SQL {
  const parts: SQL[] = [
    sql`select ${ownComment.id} from ${comment} ${ownComment} where ${ownComment.authorType} = ${me.type} and ${ownComment.authorId} = ${me.id} and ${inArray(ownComment.projectId, projects)}`,
  ];
  if (me.type === "user") {
    parts.push(
      sql`select ${ownComment.id} from ${comment} ${ownComment} where ${ownComment.assigneeUserId} = ${me.id} and ${inArray(ownComment.projectId, projects)}`,
    );
  }
  parts.push(
    sql`select ${mention.commentId} from ${mention} where ${mention.personType} = ${me.type} and ${mention.personId} = ${me.id}`,
  );
  return sql.join(parts, sql` union all `);
}

/** Condition on `comment` (or an alias of it): the threads `me` sees within `scope`. */
export function visibleComments(me: Principal, scope: Scope, c: typeof comment = comment): SQL {
  const parts: SQL[] = [];
  if (scope.all.length > 0) parts.push(inArray(c.projectId, scope.all));
  if (scope.own.length > 0) {
    parts.push(
      sql`(${inArray(c.projectId, scope.own)} and ${c.id} in (${ownThreadIds(me, scope.own)}))`,
    );
  }
  if (parts.length === 0) return sql`false`;
  return sql`(${or(...parts)})`;
}
