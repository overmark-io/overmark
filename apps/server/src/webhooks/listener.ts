import { newId, type Tx } from "@overmark/db";
import { WEBHOOK_LIMITS } from "@overmark/shared/limits";
import { sql } from "drizzle-orm";
import type { DomainEvent, EventListener } from "../events";
import type { Logger } from "../logger";
import { buildPayload, type EventPayload, serializePayload, webhookEventOf } from "./payload";

// The webhook listener (MCP and webhooks design §3.2). Registered on every events registry. For
// each comment event it finds the project's enabled endpoints that take the event and, inside the
// change's transaction, inserts one pending `webhook_delivery` per endpoint. Several
// `comment.updated` events of one transaction (one PATCH that edits body, status and assignee)
// coalesce into one delivery whose `changes` lists them all. Statements on `tx` only.

export interface WebhookListenerDeps {
  publicUrl: string;
  logger: Logger;
  /** Asks the worker for a tick soon (the row commits with the change, so not at once). */
  poke?: () => void;
}

export function webhookListener(deps: WebhookListenerDeps): EventListener {
  const log = deps.logger.child({ component: "webhooks" });
  return async (tx: Tx, event: DomainEvent) => {
    const type = webhookEventOf(event);
    if (!type) return;
    // 1. The one indexed query projects without webhooks pay.
    const endpoints = await tx.execute<{ id: string } & Record<string, unknown>>(sql`
      select id from webhook_endpoint
      where project_id = ${event.projectId} and enabled and ${type} = any(events)
      order by id`);
    if (endpoints.length === 0) return;
    // 2. One payload for every endpoint.
    const payload = await buildPayload(tx, event, type, deps.publicUrl);
    if (!payload) return;
    let queued = 0;
    for (const endpoint of endpoints) {
      // 3. Coalesce with this transaction's earlier `comment.updated` to the same endpoint.
      if (type === "comment.updated") {
        const [earlier] = await tx.execute<
          { id: string; payload: string } & Record<string, unknown>
        >(sql`
          select id, payload from webhook_delivery
          where endpoint_id = ${endpoint.id} and comment_id = ${event.commentId}
            and tx_id = txid_current() and event_type = 'comment.updated' and status = 'pending'
          for update`);
        if (earlier) {
          const before = JSON.parse(earlier.payload) as EventPayload;
          const merged: EventPayload = {
            ...payload,
            data: { ...payload.data, changes: [...before.data.changes, ...payload.data.changes] },
          };
          await tx.execute(sql`
            update webhook_delivery set payload = ${serializePayload(merged)}
            where id = ${earlier.id}`);
          queued++;
          continue;
        }
      }
      // 4. A runaway queue stops growing; the endpoint auto-disables if it keeps failing.
      const [backlog] = await tx.execute<{ n: number } & Record<string, unknown>>(sql`
        select count(*)::int as n from (
          select 1 from webhook_delivery
          where endpoint_id = ${endpoint.id} and status = 'pending'
          limit ${WEBHOOK_LIMITS.pendingPerEndpoint + 1}) x`);
      if ((backlog?.n ?? 0) >= WEBHOOK_LIMITS.pendingPerEndpoint) {
        log.warn(
          { endpointId: endpoint.id, projectId: event.projectId },
          "webhook backlog full; event not queued for this endpoint",
        );
        continue;
      }
      await tx.execute(sql`
        insert into webhook_delivery
          (id, message_id, endpoint_id, project_id, event_type, comment_id, tx_id, payload)
        values (${newId()}, ${`msg_${newId()}`}, ${endpoint.id}, ${event.projectId}, ${type},
                ${event.commentId}, txid_current(), ${serializePayload(payload)})`);
      queued++;
    }
    // 5. The worker's 2 s tick catches it otherwise.
    if (queued > 0) deps.poke?.();
  };
}
