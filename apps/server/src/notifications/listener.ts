import { newId, type Tx } from "@overmark/db";
import type { NotificationEvent } from "@overmark/shared";
import { type SQL, sql } from "drizzle-orm";
import type { DomainEvent, EventListener } from "../events";
import type { Logger } from "../logger";

// The notification listener (notifications design §1). Registered on `events.on` only when the
// mailer is enabled. For each comment event it finds who should hear about it and, inside the
// change's transaction, upserts each recipient's digest row in `email_outbox` (one pending row
// per person and project, keyed by `dedupe_key`) and adds one `notification_item` per recipient.
// It reads only membership, follower, guest and preference rows, never comment content; whether
// the recipient may still see the thread is decided at send time (`digest.ts`).
//
// Listener rules (comments design §9): statements on `tx` only; it inserts, and updates only its
// own digest rows. A database error rolls the change back, as for every listener.

/** At most this many recipients per event (§1.1); the rest are dropped with one warning. */
export const FAN_OUT_CAP = 1000;

export interface ListenerDeps {
  /** `NOTIFY_DIGEST_SECONDS`: the first item of a digest sets `send_after = now() + window`. */
  windowSeconds: number;
  logger: Logger;
}

type Reason = NotificationEvent;

interface Plan {
  reason: Reason;
  replyId: string | null;
  /** SQL yielding `(person_type, person_id)` rows. */
  candidates: SQL;
}

/** Who an event is for, before the filters; null = nobody (§1.1 table). */
function planOf(event: DomainEvent): Plan | null {
  switch (event.type) {
    case "comment.created":
      // Staff of the project: organization members (owner, admin) and project admins and
      // moderators. Users only.
      return {
        reason: "new_comment",
        replyId: null,
        candidates: sql`
          select 'user' as person_type, m.user_id as person_id from member m
          where m.organization_id = ${event.organizationId}
          union
          select 'user', pm.user_id from project_member pm
          where pm.project_id = ${event.projectId} and pm.role in ('admin', 'moderator')`,
      };
    case "reply.created":
      // Followers; a guest only when the guest wrote the thread. People this very reply made
      // followers by mentioning them (`recordChange` step 3, same transaction, so `created_at =
      // now()`) hear about it through `comment.mentioned` only: if the mention is edited away
      // before the digest goes, nothing is left to tell them.
      return {
        reason: "reply",
        replyId: event.replyId,
        candidates: sql`
          select f.person_type, f.person_id from comment_follower f
          join comment c on c.id = f.comment_id
          where f.comment_id = ${event.commentId}
            and not (f.reason = 'mention' and f.created_at = now())
            and (f.person_type = 'user' or (c.author_type = 'guest' and c.author_id = f.person_id))`,
      };
    case "comment.mentioned": {
      if (event.mentioned.length === 0) return null;
      const rows = event.mentioned.map((p) => sql`(${p.type}::text, ${p.id}::text)`);
      return {
        reason: "mention",
        replyId: event.replyId,
        candidates: sql`select * from (values ${sql.join(rows, sql`, `)}) as v(person_type, person_id)`,
      };
    }
    case "comment.assigned":
      if (event.to === null || event.cause !== "assign") return null;
      return {
        reason: "assigned",
        replyId: null,
        candidates: sql`select 'user' as person_type, ${event.to}::text as person_id`,
      };
    case "comment.status_changed":
      if (event.to !== "resolved") return null;
      return {
        reason: "resolved",
        replyId: null,
        candidates: sql`
          select c.author_type as person_type, c.author_id as person_id from comment c
          where c.id = ${event.commentId} and c.author_type in ('user', 'guest')`,
      };
    default:
      return null;
  }
}

/**
 * The SQL condition "user `x.person_id` has `reason` on for `projectId`" (§3.1): the master
 * switch, then for `new_comment` the project row, then the global row, else on.
 */
export function userWants(reason: Reason, projectId: string): SQL {
  return sql`(
    not exists (select 1 from notification_preference p
                where p.user_id = x.person_id and p.event = 'all' and not p.enabled)
    and coalesce(
      (select p.enabled from notification_preference p
       where p.user_id = x.person_id and p.event = ${reason} and p.project_id = ${projectId}),
      (select p.enabled from notification_preference p
       where p.user_id = x.person_id and p.event = ${reason} and p.project_id is null),
      true))`;
}

interface Recipient {
  person_type: "user" | "guest";
  person_id: string;
  email: string;
}

export const digestKey = (personType: string, personId: string, projectId: string) =>
  `n:${personType}:${personId}:${projectId}`;

export function notificationListener(deps: ListenerDeps): EventListener {
  const log = deps.logger.child({ component: "notifications" });
  return async (tx: Tx, event: DomainEvent) => {
    const plan = planOf(event);
    if (!plan) return;
    const actorType = event.actor.type;
    const actorId = event.actor.id ?? "";
    // 1. Recipients with an address, not the actor, preference on; capped, by person id.
    const found = await tx.execute<Recipient & Record<string, unknown>>(sql`
      select x.person_type, x.person_id, coalesce(u.email, g.email) as email
      from (select distinct person_type, person_id from (${plan.candidates}) c) x
      left join "user" u
        on x.person_type = 'user' and u.id = x.person_id and u.email_verified = true
      left join project_guest g
        on x.person_type = 'guest' and g.id = x.person_id and g.project_id = ${event.projectId}
       and g.email is not null and g.email_verified_at is not null and g.revoked_at is null
       and g.email_notify = true
      where not (x.person_type = ${actorType} and x.person_id = ${actorId})
        and (u.id is not null or g.id is not null)
        and (x.person_type <> 'user' or ${userWants(plan.reason, event.projectId)})
      order by x.person_id, x.person_type
      limit ${FAN_OUT_CAP + 1}`);
    if (found.length === 0) return;
    let recipients = [...found] as Recipient[];
    if (recipients.length > FAN_OUT_CAP) {
      log.warn(
        { projectId: event.projectId, cap: FAN_OUT_CAP },
        "notification fan-out cap reached; some people were not notified",
      );
      recipients = recipients.slice(0, FAN_OUT_CAP);
    }
    // 2. Digest rows, upserted in key order (deadlock-free between two writers). The no-op
    // DO UPDATE takes the pending row's lock until this change commits, so the worker's claim
    // (FOR UPDATE SKIP LOCKED) skips it and then sees the new item; a row already claimed no
    // longer matches the partial index and a new pending row is inserted instead.
    const keyed = recipients
      .map((r) => ({ ...r, key: digestKey(r.person_type, r.person_id, event.projectId) }))
      .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
    const values = keyed.map(
      (r) => sql`(${newId()}::text, ${r.email.trim()}::text, ${r.key}::text)`,
    );
    const rows = await tx.execute<{ id: string; dedupe_key: string } & Record<string, unknown>>(sql`
      insert into email_outbox
        (id, kind, template, to_email, payload, organization_id, project_id, dedupe_key, send_after)
      select v.id, 'notification', 'notification', v.email, '{}'::jsonb,
             ${event.organizationId}, ${event.projectId}, v.key,
             now() + make_interval(secs => ${deps.windowSeconds})
      from (values ${sql.join(values, sql`, `)}) as v(id, email, key)
      order by v.key
      on conflict (dedupe_key) where status = 'pending'
      do update set dedupe_key = excluded.dedupe_key
      returning id, dedupe_key`);
    const outboxOf = new Map(rows.map((r) => [r.dedupe_key, r.id]));
    // 3. One item per recipient; a repeat of the same event is a no-op.
    const items = keyed.flatMap((r) => {
      const outboxId = outboxOf.get(r.key);
      if (!outboxId) return [];
      return [
        sql`(${newId()}, ${outboxId}, ${r.person_type}, ${r.person_id}, ${event.organizationId},
             ${event.projectId}, ${event.commentId}, ${plan.replyId}, ${plan.reason}, ${event.id},
             ${actorType}, ${event.actor.name.slice(0, 80) || "Someone"})`,
      ];
    });
    if (items.length === 0) return;
    await tx.execute(sql`
      insert into notification_item
        (id, outbox_id, person_type, person_id, organization_id, project_id, comment_id, reply_id,
         reason, event_id, actor_type, actor_name)
      values ${sql.join(items, sql`, `)}
      on conflict (outbox_id, event_id, reason, person_type, person_id) do nothing`);
  };
}
