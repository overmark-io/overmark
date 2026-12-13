import { type DbOrTx, schema } from "@overmark/db";
import type { Actor, CommentCounts } from "@overmark/shared";
import { and, count, inArray } from "drizzle-orm";
import type { ProjectRow } from "../access";
import { commentScope, principalOf, visibleComments } from "./visibility";

// Visible threads by status for several projects in one statement (MCP design §2.4, for
// `list_projects`). `visibleComments` is in the statement, as for every reader of `comment`.

const { comment } = schema;

const zero = (): CommentCounts => ({ open: 0, inProgress: 0, resolved: 0 });

/** Counts per project id; every project of `rows` is in the map (zeros when nothing visible). */
export async function countsByProject(
  db: DbOrTx,
  actor: Actor,
  rows: readonly ProjectRow[],
): Promise<Map<string, CommentCounts>> {
  const out = new Map(rows.map((r) => [r.id, zero()]));
  const me = principalOf(actor);
  if (me === null || rows.length === 0) return out;
  const found = await db
    .select({ projectId: comment.projectId, status: comment.status, n: count() })
    .from(comment)
    .where(
      and(
        inArray(
          comment.projectId,
          rows.map((r) => r.id),
        ),
        visibleComments(me, commentScope(actor, rows)),
      ),
    )
    .groupBy(comment.projectId, comment.status);
  for (const r of found) {
    const c = out.get(r.projectId);
    if (!c) continue;
    if (r.status === "open") c.open = r.n;
    else if (r.status === "in_progress") c.inProgress = r.n;
    else if (r.status === "resolved") c.resolved = r.n;
  }
  return out;
}
