import { type DbOrTx, schema } from "@overmark/db";
import { type Actor, can, type Person } from "@overmark/shared";
import { and, eq, inArray } from "drizzle-orm";
import { type ProjectRow, projectResource } from "../access";
import {
  type CommentView,
  commentQuery,
  loadExtras,
  type ReplyView,
  replyQuery,
} from "./serialize";
import { commentScope, principalOf, visibleComments } from "./visibility";

// What a notification email may say (notifications design §2.3 step 5): the comments and replies
// of a digest as the recipient may see them now. `visibleComments` is in the same statement as
// the ids; replies are read only for threads that came back; mentions are filtered per reader by
// `loadExtras` (comments C B1/C13). The instance admin role is never used (as the inbox, C6).

const { comment, commentReply } = schema;

export interface NotificationContent {
  comments: Map<string, CommentView>;
  replies: Map<string, ReplyView>;
  /** Visible mentions by `commentId` or `commentId:replyId`. */
  mentions: Map<string, Person[]>;
}

export async function loadForNotification(
  db: DbOrTx,
  actor: Actor,
  project: ProjectRow,
  commentIds: readonly string[],
  replyIds: readonly string[],
  publicUrl: string,
): Promise<NotificationContent> {
  const empty: NotificationContent = {
    comments: new Map(),
    replies: new Map(),
    mentions: new Map(),
  };
  const me = principalOf(actor);
  if (me === null || commentIds.length === 0) return empty;
  const own: Actor = actor.type === "user" ? { ...actor, isInstanceAdmin: false } : actor;
  if (!can(own, "comment.read", projectResource(project)).allowed) return empty;
  const scope = commentScope(own, [project]);
  const rows = await commentQuery(db).where(
    and(
      inArray(comment.id, [...new Set(commentIds)]),
      eq(comment.projectId, project.id),
      visibleComments(me, scope),
    ),
  );
  if (rows.length === 0) return empty;
  const visible = rows.map((r) => r.id);
  const replies =
    replyIds.length === 0
      ? []
      : await replyQuery(db).where(
          and(
            inArray(commentReply.id, [...new Set(replyIds)]),
            inArray(commentReply.commentId, visible),
          ),
        );
  const extras = await loadExtras(db, own, rows, [project], publicUrl);
  return {
    comments: new Map(rows.map((r) => [r.id, r])),
    replies: new Map(replies.map((r) => [r.id, r])),
    mentions: extras.mentions,
  };
}
