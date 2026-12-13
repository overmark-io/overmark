import type { Tx } from "@overmark/db";
import type { CommentStatus } from "@overmark/shared";

// Domain events (comments design §9). Every comment state change emits through `emit` with the
// open transaction, from `recordChange`. A listener (the notifier, the webhook queue) writes its
// own durable row through `tx`, so it commits or rolls back with the change; nothing is lost and
// nothing phantom is delivered.
//
// Contract for listeners: only statements on `tx`; no network, no pool, no `auth.api`. A listener
// that throws rolls the change back, so it must only insert. Payloads carry ids, never bodies; a
// consumer reads what it needs through `tx` and applies `visibleComments` per recipient at
// delivery time (follower rows can outlive visibility).

export interface EventBase {
  /** `newId()`. */
  id: string;
  /** The comment's `last_activity_at` (activity kinds) or the clock time, microseconds, UTC. */
  at: string;
  organizationId: string;
  projectId: string;
  commentId: string;
  actor: { type: "user" | "guest" | "api_key" | "system"; id: string | null; name: string };
}

export type DomainEvent = EventBase &
  (
    | { type: "comment.created" }
    /** What changed besides activity: the body, or the screenshot was removed. */
    | { type: "comment.updated"; fields: CommentUpdatedField[] }
    | { type: "comment.deleted" }
    | { type: "comment.status_changed"; from: CommentStatus; to: CommentStatus }
    | {
        type: "comment.assigned";
        from: string | null;
        to: string | null;
        cause: "assign" | "access_removed";
      }
    | {
        type: "comment.mentioned";
        replyId: string | null;
        mentioned: { type: "user" | "guest"; id: string }[];
      }
    | { type: "reply.created"; replyId: string }
    | { type: "reply.updated"; replyId: string }
    | { type: "reply.deleted"; replyId: string }
  );

export type CommentUpdatedField = "body" | "screenshot";

export type EventListener = (tx: Tx, event: DomainEvent) => Promise<void>;

export interface Events {
  on(listener: EventListener): void;
  /** Runs the listeners in registration order, each awaited; takes `Tx`, never the pool. */
  emit(tx: Tx, event: DomainEvent): Promise<void>;
}

export function createEvents(): Events {
  const listeners: EventListener[] = [];
  return {
    on(listener) {
      listeners.push(listener);
    },
    async emit(tx, event) {
      for (const listener of listeners) await listener(tx, event);
    },
  };
}
