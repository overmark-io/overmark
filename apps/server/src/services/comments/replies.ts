import { newId, schema } from "@overmark/db";
import { ApiError, COMMENT_LIMITS, type Comment, type Reply } from "@overmark/shared";
import { and, eq, sql } from "drizzle-orm";
import { type Caller, record } from "../audit";
import { openThread } from "./access";
import { recordChange } from "./changes";
import { type CommentDeps, chargeMentions, viewOf, type WriteDeps, wroteIt } from "./comments";
import { validateMentions } from "./mentions";
import { attribution } from "./principal";
import { loadExtras, replyQuery, toComment, toReply } from "./serialize";

// Replies (comments design §2.2, §5). Creating one needs `comment.create` on a thread the caller
// sees; editing or deleting one is "own, else moderate" on the reply's author.

const { commentReply } = schema;

type Ids = { projectId: string; commentId: string };

async function replyView(tx: Parameters<typeof replyQuery>[0], replyId: string, commentId: string) {
  const [view] = await replyQuery(tx).where(
    and(eq(commentReply.id, replyId), eq(commentReply.commentId, commentId)),
  );
  if (!view) throw new ApiError("not_found", "No such reply.");
  return view;
}

/** Adds a reply; at most 200 per thread (409 `conflict` beyond). */
export async function create(
  deps: WriteDeps,
  by: Caller,
  ids: Ids,
  body: string,
): Promise<{ reply: Reply; comment: Comment }> {
  return deps.db.transaction(async (tx) => {
    const open = await openThread(tx, by, ids, "comment.create");
    if (open.comment.replyCount >= COMMENT_LIMITS.repliesPerThread) {
      throw new ApiError(
        "conflict",
        `A thread can have at most ${COMMENT_LIMITS.repliesPerThread} replies.`,
      );
    }
    const mentions = await validateMentions(tx, open.actor, open.project, open.me, body);
    chargeMentions(deps, open.me, mentions.length);
    const author = await attribution(tx, by);
    const [reply] = await tx
      .insert(commentReply)
      .values({
        id: newId(),
        commentId: open.comment.id,
        authorType: author.type,
        authorId: author.id,
        authorName: author.name,
        body,
        createdAt: sql`clock_timestamp()`,
      })
      .returning();
    if (!reply) throw new Error("reply insert returned nothing");
    const after = await recordChange(tx, deps, by, open.project, {
      kind: "reply.created",
      comment: open.comment,
      reply,
    });
    deps.onWritten?.();
    const extras = await loadExtras(
      tx,
      open.actor,
      [open.comment],
      [open.project],
      deps.config.publicUrl,
    );
    return {
      reply: toReply(
        open.actor,
        open.project,
        await replyView(tx, reply.id, open.comment.id),
        extras,
      ),
      comment: toComment(open.actor, open.project, await viewOf(tx, after), extras),
    };
  });
}

/** Edits a reply's body. */
export async function update(
  deps: CommentDeps,
  by: Caller,
  ids: Ids & { replyId: string },
  body: string,
): Promise<{ reply: Reply }> {
  return deps.db.transaction(async (tx) => {
    const open = await openThread(tx, by, ids, "manage", { replyId: ids.replyId });
    const reply = open.reply;
    if (!reply) throw new ApiError("not_found", "No such reply.");
    if (body !== reply.body) {
      const added = await validateMentions(tx, open.actor, open.project, open.me, body, {
        commentId: open.comment.id,
        replyId: reply.id,
      });
      chargeMentions(deps, open.me, added.length);
      const editor = await attribution(tx, by);
      const [edited] = await tx
        .update(commentReply)
        .set({
          body,
          editedAt: sql`clock_timestamp()`,
          editedByType: editor.type,
          editedById: editor.id,
          editedByName: editor.name,
        })
        .where(and(eq(commentReply.id, reply.id), eq(commentReply.commentId, open.comment.id)))
        .returning();
      if (!edited) throw new ApiError("not_found", "No such reply.");
      if (!wroteIt(by, reply)) {
        await record(tx, by, {
          action: "reply.edit",
          organizationId: open.project.organizationId,
          projectId: open.project.id,
          targetType: "reply",
          targetId: reply.id,
          meta: {
            commentId: open.comment.id,
            replyId: reply.id,
            authorType: reply.authorType,
            authorId: reply.authorId,
          },
        });
      }
      await recordChange(tx, deps, by, open.project, {
        kind: "reply.updated",
        comment: open.comment,
        reply: edited,
      });
    }
    const extras = await loadExtras(
      tx,
      open.actor,
      [open.comment],
      [open.project],
      deps.config.publicUrl,
    );
    return {
      reply: toReply(
        open.actor,
        open.project,
        await replyView(tx, reply.id, open.comment.id),
        extras,
      ),
    };
  });
}

/** Deletes a reply; someone else's writes `reply.delete` to the audit log (never the body). */
export async function remove(
  deps: Pick<CommentDeps, "db" | "events">,
  by: Caller,
  ids: Ids & { replyId: string },
): Promise<void> {
  await deps.db.transaction(async (tx) => {
    const open = await openThread(tx, by, ids, "manage", {
      replyId: ids.replyId,
      operation: "delete",
    });
    const reply = open.reply;
    if (!reply) throw new ApiError("not_found", "No such reply.");
    await tx
      .delete(commentReply)
      .where(and(eq(commentReply.id, reply.id), eq(commentReply.commentId, open.comment.id)));
    await recordChange(tx, deps, by, open.project, {
      kind: "reply.deleted",
      comment: open.comment,
      reply,
    });
    if (!wroteIt(by, reply)) {
      await record(tx, by, {
        action: "reply.delete",
        organizationId: open.project.organizationId,
        projectId: open.project.id,
        targetType: "reply",
        targetId: reply.id,
        meta: {
          commentId: open.comment.id,
          replyId: reply.id,
          authorType: reply.authorType,
          authorId: reply.authorId,
        },
      });
    }
  });
}
