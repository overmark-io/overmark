import { type Db, schema } from "@overmark/db";
import { ApiError } from "@overmark/shared";
import { and, eq } from "drizzle-orm";
import type { Caller } from "../audit";
import { openThread } from "./access";
import { type PersonRef, personOfCaller } from "./principal";

// Following by hand (comments design §6.1): follow and unfollow.
// Each goes through `openThread` with `comment.follow`, so it re-checks role and visibility under
// the thread's row lock; API keys are refused there (403).

const { commentFollower } = schema;

type Ids = { projectId: string; commentId: string };

/** The caller as a person; API keys have none (403). */
export function person(by: Caller): PersonRef {
  const me = personOfCaller(by);
  if (me === null) throw new ApiError("forbidden", "You do not have permission to do this.");
  return me;
}

/** Follows the thread by hand; a reason already there stays. */
export async function followThread(db: Db, by: Caller, ids: Ids): Promise<{ following: true }> {
  return db.transaction(async (tx) => {
    await openThread(tx, by, ids, "comment.follow");
    const me = person(by);
    await tx
      .insert(commentFollower)
      .values({ commentId: ids.commentId, personType: me.type, personId: me.id, reason: "manual" })
      .onConflictDoNothing();
    return { following: true as const };
  });
}

/** Stops following; a later reply by, mention of or assignment to them follows again. */
export async function unfollowThread(db: Db, by: Caller, ids: Ids): Promise<{ following: false }> {
  return db.transaction(async (tx) => {
    await openThread(tx, by, ids, "comment.follow", { operation: "delete" });
    const me = person(by);
    await tx
      .delete(commentFollower)
      .where(
        and(
          eq(commentFollower.commentId, ids.commentId),
          eq(commentFollower.personType, me.type),
          eq(commentFollower.personId, me.id),
        ),
      );
    return { following: false as const };
  });
}
