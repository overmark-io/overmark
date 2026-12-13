import { type DbOrTx, newId, schema, type Tx } from "@overmark/db";
import type { CommentStatus, MentionRef } from "@overmark/shared";
import { eq, getTableColumns, sql } from "drizzle-orm";
import type { CommentUpdatedField, DomainEvent, Events } from "../../events";
import type { ProjectRow } from "../access";
import type { Caller } from "../audit";
import { exactTimestamp } from "../cursor";
import type { CommentRow, ReplyRow } from "./access";
import { type BodyRef, syncMentions } from "./mentions";
import { attribution, type PersonRef, personOfCaller } from "./principal";

// The one function every comment state change calls, inside the transaction of the change
// (comments design §9):
//   1. activity kinds bump `last_activity_at`; reply create/delete adjust `reply_count`;
//   2. kinds that carry a body store its mention rows and find who is newly mentioned;
//   3. follow rows: author, reply, assigned, newly mentioned (first reason stays);
//   4. the writer's read row, on activity (people only);
//   5. the event for the change, then `comment.mentioned` when step 2 found anyone.
// Mention validation (the 400s) happens in the service before the row is written; step 2 only
// stores what the body says.

const { comment, commentFollower, commentRead } = schema;

export type Change =
  | { kind: "comment.created"; comment: CommentRow }
  /** Body edited, or the screenshot removed (`fields`). */
  | { kind: "comment.updated"; comment: CommentRow; fields: CommentUpdatedField[] }
  | { kind: "comment.status_changed"; comment: CommentRow; from: CommentStatus; to: CommentStatus }
  | {
      kind: "comment.assigned";
      comment: CommentRow;
      from: string | null;
      to: string | null;
      cause: "assign" | "access_removed";
    }
  | { kind: "comment.deleted"; comment: CommentRow }
  | { kind: "reply.created"; comment: CommentRow; reply: ReplyRow }
  | { kind: "reply.updated"; comment: CommentRow; reply: ReplyRow }
  | { kind: "reply.deleted"; comment: CommentRow; reply: ReplyRow };

/** What `recordChange` needs besides the transaction. */
export interface ChangeDeps {
  events: Events;
}

/** Kinds that count as activity (§6.4): they move `last_activity_at`. */
const ACTIVITY = new Set<Change["kind"]>([
  "comment.created",
  "reply.created",
  "comment.status_changed",
  "comment.assigned",
]);

type Person = PersonRef;
type FollowReason = "author" | "reply" | "mention" | "assigned";

/** The body a change writes, if any, with its text. */
function bodyOf(change: Change): { ref: BodyRef; text: string } | null {
  switch (change.kind) {
    case "comment.created":
    case "comment.updated":
      return { ref: { commentId: change.comment.id, replyId: null }, text: change.comment.body };
    case "reply.created":
    case "reply.updated":
      return {
        ref: { commentId: change.comment.id, replyId: change.reply.id },
        text: change.reply.body,
      };
    default:
      return null;
  }
}

async function follow(
  tx: DbOrTx,
  commentId: string,
  people: Person[],
  reason: FollowReason,
): Promise<void> {
  if (people.length === 0) return;
  await tx
    .insert(commentFollower)
    .values(people.map((p) => ({ commentId, personType: p.type, personId: p.id, reason })))
    .onConflictDoNothing();
}

async function actorOf(tx: DbOrTx, by: Caller): Promise<DomainEvent["actor"]> {
  if (by.type === "system" || by.id === null) {
    return { type: "system", id: null, name: "system" };
  }
  const a = await attribution(tx, by);
  return { type: a.type, id: a.id, name: a.name };
}

/**
 * Records `change` in `tx` and returns the comment row as it is afterwards. The caller holds the
 * comment's row lock (or just inserted it), so the activity time only ever moves forward and is
 * strictly increasing per thread.
 */
export async function recordChange(
  tx: Tx,
  deps: ChangeDeps,
  by: Caller,
  project: ProjectRow,
  change: Change,
): Promise<CommentRow> {
  const activity = ACTIVITY.has(change.kind);

  // 1. Activity time and reply count.
  const set: Record<string, unknown> = {};
  if (activity) {
    set.lastActivityAt = sql`greatest(${comment.lastActivityAt} + interval '1 microsecond', clock_timestamp())`;
  }
  if (change.kind === "reply.created") set.replyCount = sql`${comment.replyCount} + 1`;
  if (change.kind === "reply.deleted") set.replyCount = sql`greatest(${comment.replyCount} - 1, 0)`;
  let row = change.comment;
  let at: string | null = null;
  if (Object.keys(set).length > 0) {
    const [updated] = await tx
      .update(comment)
      .set(set)
      .where(eq(comment.id, change.comment.id))
      .returning({ ...getTableColumns(comment), at: exactTimestamp(comment.lastActivityAt) });
    if (updated) {
      const { at: exact, ...rest } = updated;
      row = rest;
      if (activity) at = exact;
    }
  }
  at ??= await clockNow(tx);

  // 2. Mention rows of the written body.
  const writer = personOfCaller(by);
  const body = bodyOf(change);
  let mentioned: MentionRef[] = [];
  if (body) {
    const me = writer ?? { type: "api_key" as const, id: by.id ?? "" };
    mentioned = await syncMentions(tx, body.ref, body.text, me);
  }

  // 3. Follow rows (API keys never get one).
  if (writer && change.kind === "comment.created") await follow(tx, row.id, [writer], "author");
  if (writer && change.kind === "reply.created") await follow(tx, row.id, [writer], "reply");
  if (change.kind === "comment.assigned" && change.to !== null) {
    await follow(tx, row.id, [{ type: "user", id: change.to }], "assigned");
  }
  await follow(tx, row.id, mentioned, "mention");

  // 4. The writer's own activity is never unread for them.
  if (activity && writer) {
    await tx
      .insert(commentRead)
      .values({
        commentId: row.id,
        personType: writer.type,
        personId: writer.id,
        lastReadAt: sql`${at}::timestamptz`,
      })
      .onConflictDoUpdate({
        target: [commentRead.personType, commentRead.personId, commentRead.commentId],
        set: { lastReadAt: sql`greatest(${commentRead.lastReadAt}, excluded.last_read_at)` },
      });
  }

  // 5. Events, in the transaction.
  const base = {
    at,
    organizationId: project.organizationId,
    projectId: project.id,
    commentId: row.id,
    actor: await actorOf(tx, by),
  };
  await deps.events.emit(tx, { id: newId(), ...base, ...eventOf(change) });
  if (mentioned.length > 0) {
    await deps.events.emit(tx, {
      id: newId(),
      ...base,
      type: "comment.mentioned",
      replyId: body?.ref.replyId ?? null,
      mentioned: mentioned.map((m) => ({ type: m.type, id: m.id })),
    });
  }
  return row;
}

async function clockNow(tx: DbOrTx): Promise<string> {
  const [r] = await tx.execute<{ at: string }>(
    sql`select ${exactTimestamp(sql`clock_timestamp()`)} as at`,
  );
  return r?.at ?? new Date().toISOString();
}

type EventPayload = DomainEvent extends infer E
  ? E extends DomainEvent
    ? Omit<E, "id" | "at" | "organizationId" | "projectId" | "commentId" | "actor">
    : never
  : never;

function eventOf(change: Change): EventPayload {
  switch (change.kind) {
    case "comment.created":
    case "comment.deleted":
      return { type: change.kind };
    case "comment.updated":
      return { type: change.kind, fields: change.fields };
    case "comment.status_changed":
      return { type: change.kind, from: change.from, to: change.to };
    case "comment.assigned":
      return { type: change.kind, from: change.from, to: change.to, cause: change.cause };
    case "reply.created":
    case "reply.updated":
    case "reply.deleted":
      return { type: change.kind, replyId: change.reply.id };
  }
}
