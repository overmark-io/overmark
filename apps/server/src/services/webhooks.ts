import { type Db, newId, schema, type Tx } from "@overmark/db";
import {
  ApiError,
  type CreateWebhookBody,
  type UpdateWebhookBody,
  WEBHOOK_LIMITS,
  type WebhookDeliveriesQuery,
} from "@overmark/shared";
import type {
  WebhookDelivery,
  WebhookDeliveryDetail,
  WebhookDeliveryPage,
  WebhookEndpoint,
  WebhookEvent,
  WebhookEventType,
  WebhookWithSecret,
} from "@overmark/shared/types";
import { and, count, desc, eq, getTableColumns, inArray, type SQL, sql } from "drizzle-orm";
import { recheck } from "../permissions/recheck";
import { assertWritable } from "../plans";
import { serializePayload, testPayload } from "../webhooks/payload";
import { decryptSecret, encryptSecret, generateSecret, secretStart } from "../webhooks/secrets";
import {
  addressAllowed,
  checkUrl,
  compileAllowlist,
  type Resolver,
  type WebhookPolicy,
  WebhookUrlError,
} from "../webhooks/ssrf";
import { hostOf } from "../webhooks/worker";
import { projectResource } from "./access";
import { type Caller, record } from "./audit";
import { afterCursor, encodeCursor, exactTimestamp } from "./cursor";

// Webhook endpoints and their deliveries (MCP and webhooks design §3.6). Routes load the project
// through the actor's access and authorize `project.webhooks`; every write here runs in one
// transaction that locks the project row, re-checks the caller's right on it, makes the change
// and writes the audit row. Audit meta carries the host, never the full URL or a secret.

const { project, webhookDelivery, webhookEndpoint } = schema;

type EndpointRow = typeof webhookEndpoint.$inferSelect;
type DeliveryRow = typeof webhookDelivery.$inferSelect;

export interface WebhookServiceDeps {
  db: Db;
  config: { authSecret: string; webhooks: WebhookPolicy };
  /** DNS for the URL check; tests stub it. */
  resolve?: Resolver;
}

export interface Target {
  organizationId: string;
  projectId: string;
}

const iso = (d: Date | null) => (d === null ? null : d.toISOString());

export function toEndpoint(row: EndpointRow): WebhookEndpoint {
  return {
    id: row.id,
    projectId: row.projectId,
    url: row.url,
    description: row.description,
    events: row.events as WebhookEvent[],
    secretStart: row.secretStart,
    previousSecretExpiresAt:
      row.previousSecretExpiresAt && row.previousSecretExpiresAt > new Date()
        ? row.previousSecretExpiresAt.toISOString()
        : null,
    enabled: row.enabled,
    disabledReason: row.disabledReason as WebhookEndpoint["disabledReason"],
    disabledAt: iso(row.disabledAt),
    consecutiveFailures: row.consecutiveFailures,
    failingSince: iso(row.failingSince),
    lastSuccessAt: iso(row.lastSuccessAt),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function toDelivery(row: DeliveryRow): WebhookDelivery {
  const pending = row.status === "pending" || row.status === "sending";
  return {
    id: row.id,
    messageId: row.messageId,
    eventType: row.eventType as WebhookEventType,
    status: row.status as WebhookDelivery["status"],
    attempts: row.attempts,
    nextAttemptAt: pending ? row.nextAttemptAt.toISOString() : null,
    lastAttemptAt: iso(row.lastAttemptAt),
    responseStatus: row.responseStatus,
    responseMs: row.responseMs,
    lastError: row.lastError,
    isTest: row.isTest,
    redeliveryOf: row.redeliveryOf,
    createdAt: row.createdAt.toISOString(),
    deliveredAt: iso(row.deliveredAt),
  };
}

function prettyPayload(payload: string): string {
  try {
    return JSON.stringify(JSON.parse(payload), null, 2);
  } catch {
    return payload;
  }
}

const DNS_TIMEOUT_MS = 3000;

/**
 * The URL rules at save time (§3.6), outside any transaction: the shape, then every address the
 * host resolves to (3 s). A blocked address or a host that does not resolve is 400 on `url`.
 */
export async function validateUrl(
  deps: WebhookServiceDeps,
  raw: string,
  options: { instanceAdmin: boolean },
): Promise<string> {
  const policy = deps.config.webhooks;
  const allow = compileAllowlist(policy);
  const invalid = (message: string) =>
    new ApiError("validation", message, { issues: [{ path: ["url"], message }], field: "url" });
  const privateMessage = options.instanceAdmin
    ? "That address is on a private network. Overmark only sends to public addresses, or to a host in WEBHOOK_ALLOWED_HOSTS."
    : "That address is on a private network. Overmark only sends to public addresses.";
  let checked: ReturnType<typeof checkUrl>;
  try {
    checked = checkUrl(raw, policy, allow);
  } catch (error) {
    if (!(error instanceof WebhookUrlError)) throw error;
    if (error.reason === "private" || error.reason === "local_name") {
      throw invalid(privateMessage);
    }
    throw invalid(error.message);
  }
  if (checked.literal || checked.allowedByName) return checked.url.href;
  const resolve = deps.resolve ?? (await import("../webhooks/ssrf")).systemResolver;
  let timer: NodeJS.Timeout | undefined;
  const addresses = await Promise.race([
    resolve(checked.host),
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("timeout")), DNS_TIMEOUT_MS);
    }),
  ])
    .catch(() => null)
    .finally(() => clearTimeout(timer));
  if (!addresses || addresses.length === 0) throw invalid("We couldn't find that host.");
  if (addresses.some((a) => !addressAllowed(checked, a.address, allow))) {
    throw invalid(privateMessage);
  }
  return checked.url.href;
}

/** Locks the project row and re-checks `project.webhooks` on it (review N2). */
async function lockProject(tx: Tx, by: Caller, target: Target, operation?: "delete" | "read") {
  const [row] = await tx
    .select()
    .from(project)
    .where(and(eq(project.id, target.projectId), eq(project.organizationId, target.organizationId)))
    .for("update");
  if (!row) throw new ApiError("not_found", "No such project.");
  await recheck(tx, by, "project.webhooks", projectResource(row), { operation });
  return row;
}

async function endpointIn(tx: Tx | Db, target: Target, webhookId: string): Promise<EndpointRow> {
  const [row] = await tx
    .select()
    .from(webhookEndpoint)
    .where(and(eq(webhookEndpoint.id, webhookId), eq(webhookEndpoint.projectId, target.projectId)));
  if (!row) throw new ApiError("not_found", "No such webhook.");
  return row;
}

const meta = (row: Pick<EndpointRow, "id" | "url" | "events">) => ({
  webhookId: row.id,
  host: hostOf(row.url),
  events: row.events,
});

export async function list(db: Db, target: Target): Promise<WebhookEndpoint[]> {
  const rows = await db
    .select()
    .from(webhookEndpoint)
    .where(eq(webhookEndpoint.projectId, target.projectId))
    .orderBy(webhookEndpoint.createdAt, webhookEndpoint.id);
  return rows.map(toEndpoint);
}

export async function get(db: Db, target: Target, webhookId: string): Promise<WebhookEndpoint> {
  return toEndpoint(await endpointIn(db, target, webhookId));
}

export async function create(
  deps: WebhookServiceDeps,
  by: Caller,
  target: Target,
  input: CreateWebhookBody,
  options: { instanceAdmin: boolean },
): Promise<WebhookWithSecret> {
  if (by.billing)
    await assertWritable(deps.db, target.organizationId, "project.webhooks", by.billing);
  const url = await validateUrl(deps, input.url, options);
  const secret = generateSecret();
  const id = newId();
  const secretEnc = encryptSecret(deps.config.authSecret, id, secret);
  return deps.db.transaction(async (tx) => {
    await lockProject(tx, by, target);
    const [existing] = await tx
      .select({ n: count() })
      .from(webhookEndpoint)
      .where(eq(webhookEndpoint.projectId, target.projectId));
    if ((existing?.n ?? 0) >= WEBHOOK_LIMITS.perProject) {
      throw new ApiError(
        "limit_reached",
        `A project can have at most ${WEBHOOK_LIMITS.perProject} webhooks.`,
        { limit: WEBHOOK_LIMITS.perProject },
      );
    }
    const [row] = await tx
      .insert(webhookEndpoint)
      .values({
        id,
        projectId: target.projectId,
        url,
        description: input.description ?? null,
        events: input.events,
        secretEnc,
        secretStart: secretStart(secret),
        createdBy: by.type === "user" ? by.id : null,
      })
      .returning();
    if (!row) throw new Error("webhook insert returned nothing");
    await record(tx, by, {
      action: "webhook.create",
      organizationId: target.organizationId,
      projectId: target.projectId,
      targetType: "webhook",
      targetId: row.id,
      meta: meta(row),
    });
    return { webhook: toEndpoint(row), secret };
  });
}

export async function update(
  deps: WebhookServiceDeps,
  by: Caller,
  target: Target,
  webhookId: string,
  input: UpdateWebhookBody,
  options: { instanceAdmin: boolean },
): Promise<WebhookEndpoint> {
  if (by.billing && input.url !== undefined)
    await assertWritable(deps.db, target.organizationId, "project.webhooks", by.billing);
  const url = input.url === undefined ? undefined : await validateUrl(deps, input.url, options);
  return deps.db.transaction(async (tx) => {
    await lockProject(tx, by, target);
    const [before] = await tx
      .select()
      .from(webhookEndpoint)
      .where(
        and(eq(webhookEndpoint.id, webhookId), eq(webhookEndpoint.projectId, target.projectId)),
      )
      .for("update");
    if (!before) throw new ApiError("not_found", "No such webhook.");
    const set: Partial<typeof webhookEndpoint.$inferInsert> = {};
    const changed: string[] = [];
    if (url !== undefined && url !== before.url) {
      set.url = url;
      changed.push("url");
    }
    if (input.description !== undefined && input.description !== before.description) {
      set.description = input.description;
      changed.push("description");
    }
    if (input.events !== undefined && input.events.join() !== before.events.join()) {
      set.events = input.events;
      changed.push("events");
    }
    if (input.enabled !== undefined && input.enabled !== before.enabled) {
      changed.push("enabled");
      if (input.enabled) {
        Object.assign(set, {
          enabled: true,
          disabledReason: null,
          disabledAt: null,
          consecutiveFailures: 0,
          failingSince: null,
        });
      } else {
        Object.assign(set, {
          enabled: false,
          disabledReason: "manual",
          disabledAt: new Date(),
        });
      }
    }
    if (changed.length === 0) return toEndpoint(before);
    const [after] = await tx
      .update(webhookEndpoint)
      .set({ ...set, updatedAt: new Date() })
      .where(eq(webhookEndpoint.id, before.id))
      .returning();
    if (!after) throw new ApiError("not_found", "No such webhook.");
    if (input.enabled === false && before.enabled) {
      // Turned off by hand: nothing queued goes out later.
      await tx
        .update(webhookDelivery)
        .set({ status: "failed", lastError: "endpoint disabled", lockedUntil: null })
        .where(
          and(eq(webhookDelivery.endpointId, before.id), eq(webhookDelivery.status, "pending")),
        );
    }
    await record(tx, by, {
      action: "webhook.update",
      organizationId: target.organizationId,
      projectId: target.projectId,
      targetType: "webhook",
      targetId: before.id,
      meta: { ...meta(after), changed },
    });
    return toEndpoint(after);
  });
}

export async function remove(
  deps: WebhookServiceDeps,
  by: Caller,
  target: Target,
  webhookId: string,
): Promise<void> {
  await deps.db.transaction(async (tx) => {
    await lockProject(tx, by, target, "delete");
    const [row] = await tx
      .delete(webhookEndpoint)
      .where(
        and(eq(webhookEndpoint.id, webhookId), eq(webhookEndpoint.projectId, target.projectId)),
      )
      .returning();
    if (!row) throw new ApiError("not_found", "No such webhook.");
    await record(tx, by, {
      action: "webhook.delete",
      organizationId: target.organizationId,
      projectId: target.projectId,
      targetType: "webhook",
      targetId: row.id,
      meta: meta(row),
    });
  });
}

/** The clear secret; audited as `webhook.secret_reveal`. */
export async function revealSecret(
  deps: WebhookServiceDeps,
  by: Caller,
  target: Target,
  webhookId: string,
): Promise<string> {
  return deps.db.transaction(async (tx) => {
    await lockProject(tx, by, target, "read");
    const row = await endpointIn(tx, target, webhookId);
    let secret: string;
    try {
      secret = decryptSecret(deps.config.authSecret, row.id, row.secretEnc);
    } catch {
      throw new ApiError(
        "conflict",
        "This secret can't be read (AUTH_SECRET changed). Rotate it to get a new one.",
      );
    }
    await record(tx, by, {
      action: "webhook.secret_reveal",
      organizationId: target.organizationId,
      projectId: target.projectId,
      targetType: "webhook",
      targetId: row.id,
      meta: meta(row),
    });
    return secret;
  });
}

/**
 * A new secret. With `keepPreviousForHours` > 0 the old one keeps signing (a second signature)
 * that long; 0 stops it at once. An old secret that can no longer be read is dropped.
 */
export async function rotateSecret(
  deps: WebhookServiceDeps,
  by: Caller,
  target: Target,
  webhookId: string,
  keepPreviousForHours: number,
): Promise<WebhookWithSecret> {
  const secret = generateSecret();
  const secretEnc = encryptSecret(deps.config.authSecret, webhookId, secret);
  return deps.db.transaction(async (tx) => {
    await lockProject(tx, by, target);
    const [before] = await tx
      .select()
      .from(webhookEndpoint)
      .where(
        and(eq(webhookEndpoint.id, webhookId), eq(webhookEndpoint.projectId, target.projectId)),
      )
      .for("update");
    if (!before) throw new ApiError("not_found", "No such webhook.");
    let readable = true;
    try {
      decryptSecret(deps.config.authSecret, before.id, before.secretEnc);
    } catch {
      readable = false;
    }
    const keep = keepPreviousForHours > 0 && readable;
    const [after] = await tx
      .update(webhookEndpoint)
      .set({
        secretEnc,
        secretStart: secretStart(secret),
        previousSecretEnc: keep ? before.secretEnc : null,
        previousSecretExpiresAt: keep
          ? sql`now() + make_interval(hours => ${keepPreviousForHours})`
          : null,
        updatedAt: new Date(),
      })
      .where(eq(webhookEndpoint.id, before.id))
      .returning();
    if (!after) throw new ApiError("not_found", "No such webhook.");
    await record(tx, by, {
      action: "webhook.secret_rotate",
      organizationId: target.organizationId,
      projectId: target.projectId,
      targetType: "webhook",
      targetId: before.id,
      meta: { ...meta(after), keepPreviousForHours: keep ? keepPreviousForHours : 0 },
    });
    return { webhook: toEndpoint(after), secret };
  });
}

/** Queues a `webhook.test` delivery (also on a disabled endpoint); the route then sends it. */
export async function queueTest(
  deps: WebhookServiceDeps,
  by: Caller,
  target: Target,
  webhookId: string,
): Promise<string> {
  return deps.db.transaction(async (tx) => {
    const p = await lockProject(tx, by, target);
    const row = await endpointIn(tx, target, webhookId);
    const id = newId();
    await tx.insert(webhookDelivery).values({
      id,
      messageId: `msg_${newId()}`,
      endpointId: row.id,
      projectId: target.projectId,
      eventType: "webhook.test",
      payload: serializePayload(testPayload({ id: p.id, name: p.name }, row.id)),
      isTest: true,
    });
    return id;
  });
}

/** A new pending copy of a finished delivery: same `message_id` and payload. */
export async function redeliver(
  deps: WebhookServiceDeps,
  by: Caller,
  target: Target,
  webhookId: string,
  deliveryId: string,
): Promise<WebhookDelivery> {
  return deps.db.transaction(async (tx) => {
    await lockProject(tx, by, target);
    const endpoint = await endpointIn(tx, target, webhookId);
    const [original] = await tx
      .select()
      .from(webhookDelivery)
      .where(and(eq(webhookDelivery.id, deliveryId), eq(webhookDelivery.endpointId, endpoint.id)));
    if (!original) throw new ApiError("not_found", "No such delivery.");
    if (original.status === "pending" || original.status === "sending") {
      throw new ApiError("conflict", "This delivery is still being sent.");
    }
    if (!endpoint.enabled) {
      throw new ApiError("conflict", "Turn the webhook on before redelivering.");
    }
    const [row] = await tx
      .insert(webhookDelivery)
      .values({
        id: newId(),
        messageId: original.messageId,
        endpointId: endpoint.id,
        projectId: target.projectId,
        eventType: original.eventType,
        commentId: original.commentId,
        payload: original.payload,
        isTest: original.isTest,
        redeliveryOf: original.id,
      })
      .returning();
    if (!row) throw new Error("delivery insert returned nothing");
    return toDelivery(row);
  });
}

const createdAtExact = exactTimestamp(webhookDelivery.createdAt);

export async function listDeliveries(
  db: Db,
  target: Target,
  webhookId: string,
  query: WebhookDeliveriesQuery,
): Promise<WebhookDeliveryPage> {
  const endpoint = await endpointIn(db, target, webhookId);
  const limit = query.limit ?? WEBHOOK_LIMITS.deliveriesMax;
  const conditions: SQL[] = [eq(webhookDelivery.endpointId, endpoint.id)];
  if (query.status && query.status.length > 0) {
    const statuses = query.status.flatMap((s) => (s === "pending" ? ["pending", "sending"] : [s]));
    conditions.push(inArray(webhookDelivery.status, statuses));
  }
  if (query.cursor) {
    conditions.push(afterCursor(webhookDelivery.createdAt, webhookDelivery.id, query.cursor));
  }
  const rows = await db
    .select({ ...getTableColumns(webhookDelivery), createdAtExact })
    .from(webhookDelivery)
    .where(and(...conditions))
    .orderBy(desc(webhookDelivery.createdAt), desc(webhookDelivery.id))
    .limit(limit + 1);
  const items = rows.slice(0, limit);
  const last = items[items.length - 1];
  return {
    items: items.map(({ createdAtExact: _, ...row }) => toDelivery(row)),
    nextCursor:
      rows.length > limit && last ? encodeCursor({ at: last.createdAtExact, id: last.id }) : null,
  };
}

export async function getDelivery(
  db: Db,
  target: Target,
  webhookId: string,
  deliveryId: string,
): Promise<WebhookDeliveryDetail> {
  const endpoint = await endpointIn(db, target, webhookId);
  const [row] = await db
    .select()
    .from(webhookDelivery)
    .where(and(eq(webhookDelivery.id, deliveryId), eq(webhookDelivery.endpointId, endpoint.id)));
  if (!row) throw new ApiError("not_found", "No such delivery.");
  return {
    ...toDelivery(row),
    payload: prettyPayload(row.payload),
    responseExcerpt: row.responseExcerpt,
  };
}
