import { type DbOrTx, schema, type Tx } from "@overmark/db";
import { and, asc, eq, inArray } from "drizzle-orm";
import type { Events } from "../../events";
import type { ProjectRow } from "../access";
import type { Caller } from "../audit";
import { recordChange } from "./changes";

// When someone's access to projects ends (comments design §5.4). Their comments and replies stay
// with their name; mentions of them stay and grant nothing without project access; threads
// assigned to them are unassigned; their follow and read rows in those projects are deleted.

const { comment, commentFollower, commentRead, project } = schema;

export type ReleasedPerson = { type: "user"; id: string } | { type: "guest"; id: string };

/**
 * Step one of a removal transaction, before its `recheck`: locks the comments assigned to
 * `userId` in `projectIds` (lock order: comment rows before membership rows).
 */
export async function lockAssignedThreads(
  tx: DbOrTx,
  projectIds: string[],
  userId: string,
): Promise<void> {
  if (projectIds.length === 0) return;
  await tx
    .select({ id: comment.id })
    .from(comment)
    .where(and(inArray(comment.projectId, projectIds), eq(comment.assigneeUserId, userId)))
    .orderBy(asc(comment.id))
    .for("update");
}

/** The ids of an organization's projects, for removals at the organization level. */
export async function organizationProjectIds(
  tx: DbOrTx,
  organizationId: string,
): Promise<string[]> {
  const rows = await tx
    .select({ id: project.id })
    .from(project)
    .where(eq(project.organizationId, organizationId));
  return rows.map((r) => r.id);
}

/**
 * Inside the removal's transaction, after its work: deletes the person's follow and read rows on
 * threads of `projectIds`, and unassigns every thread there assigned to them (also one assigned
 * in between: the statement sees every commit before it), with one `comment.assigned` change
 * each (`to: null`, `cause: "access_removed"`). Mentions stay; they grant nothing without
 * project access, and count again if the person is re-added.
 */
export async function releasePerson(
  tx: Tx,
  deps: { events: Events },
  by: Caller,
  person: ReleasedPerson,
  projectIds: string[],
): Promise<{ threadsUnassigned: number }> {
  if (projectIds.length === 0) return { threadsUnassigned: 0 };
  const threadsUnassigned =
    person.type === "user" ? await unassign(tx, deps, by, person.id, projectIds) : 0;
  // Last: `recordChange` above writes the caller's read row, and the caller may be the person
  // leaving.
  const inProjects = (commentId: typeof commentFollower.commentId | typeof commentRead.commentId) =>
    inArray(
      commentId,
      tx.select({ id: comment.id }).from(comment).where(inArray(comment.projectId, projectIds)),
    );
  await tx
    .delete(commentFollower)
    .where(
      and(
        eq(commentFollower.personType, person.type),
        eq(commentFollower.personId, person.id),
        inProjects(commentFollower.commentId),
      ),
    );
  await tx
    .delete(commentRead)
    .where(
      and(
        eq(commentRead.personType, person.type),
        eq(commentRead.personId, person.id),
        inProjects(commentRead.commentId),
      ),
    );
  return { threadsUnassigned };
}

async function unassign(
  tx: Tx,
  deps: { events: Events },
  by: Caller,
  userId: string,
  projectIds: string[],
): Promise<number> {
  const rows = await tx
    .update(comment)
    .set({ assigneeUserId: null })
    .where(and(inArray(comment.projectId, projectIds), eq(comment.assigneeUserId, userId)))
    .returning();
  if (rows.length === 0) return 0;
  const projects = new Map(
    (
      await tx
        .select()
        .from(project)
        .where(inArray(project.id, [...new Set(rows.map((r) => r.projectId))]))
    ).map((p): [string, ProjectRow] => [p.id, p]),
  );
  for (const row of rows.sort((a, b) => (a.id < b.id ? -1 : 1))) {
    const p = projects.get(row.projectId);
    if (!p) continue;
    await recordChange(tx, deps, by, p, {
      kind: "comment.assigned",
      comment: row,
      from: userId,
      to: null,
      cause: "access_removed",
    });
  }
  return rows.length;
}
