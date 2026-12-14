import { type Db, schema } from "@overmark/db";
import { ApiError, isIsoInstant } from "@overmark/shared";
import { and, eq, sql } from "drizzle-orm";
import type { Caller } from "../audit";
import { exactTimestamp } from "../cursor";
import { openThread } from "./access";
import { person } from "./follow";

// Read state (comments design §6.3). Unread = `comment.last_activity_at` later than the person's
// `comment_read.last_read_at`. Reading a thread with GET never marks it read; the writer's own
// activity is marked read by `recordChange`.

const { comment, commentRead } = schema;

type Ids = { projectId: string; commentId: string };

/**
 * Marks the thread read up to `upTo` (the `lastActivityAt` the client displayed), clamped to
 * now, never moving backwards: `greatest(existing, least(upTo ?? now, now))`. A reply that
 * committed after `upTo` therefore stays unread.
 */
export async function markRead(
  db: Db,
  by: Caller,
  ids: Ids,
  upTo: string | undefined,
): Promise<{ unread: boolean; lastReadAt: string }> {
  if (upTo !== undefined && !isIsoInstant(upTo)) {
    throw new ApiError("validation", "Invalid upTo.");
  }
  return db.transaction(async (tx) => {
    const open = await openThread(tx, by, ids, "comment.follow", { operation: "read" });
    const me = person(by);
    const target =
      upTo === undefined
        ? sql`clock_timestamp()`
        : sql`least(${upTo}::timestamptz, clock_timestamp())`;
    const [row] = await tx
      .insert(commentRead)
      .values({
        commentId: ids.commentId,
        personType: me.type,
        personId: me.id,
        lastReadAt: target,
      })
      .onConflictDoUpdate({
        target: [commentRead.personType, commentRead.personId, commentRead.commentId],
        set: { lastReadAt: sql`greatest(${commentRead.lastReadAt}, excluded.last_read_at)` },
      })
      .returning({ exact: exactTimestamp(commentRead.lastReadAt) });
    if (!row) throw new Error("comment_read upsert returned nothing");
    // Compared in Postgres: a JS Date has milliseconds only.
    const [state] = await tx
      .select({ unread: sql<boolean>`${comment.lastActivityAt} > ${row.exact}::timestamptz` })
      .from(comment)
      .where(and(eq(comment.id, open.comment.id), eq(comment.projectId, open.project.id)));
    return { unread: Boolean(state?.unread), lastReadAt: row.exact };
  });
}
