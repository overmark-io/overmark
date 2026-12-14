import { type DbOrTx, newId, schema } from "@overmark/db";
import type { Via } from "@overmark/shared";
import type { AuditEntry } from "@overmark/shared/types";
import { and, desc, eq, getTableColumns, isNull, or, type SQL } from "drizzle-orm";
import type { Config } from "../config";
import { afterCursor, encodeCursor, exactTimestamp } from "./cursor";

const { auditLog } = schema;

/** Who performs a mutating service call. Built by the route from the actor and the decision. */
export interface Caller {
  billing: Config["billing"];
  type: "user" | "api_key" | "guest" | "system";
  id: string | null;
  /** Email, key name or guest name at the time; kept in the audit log as written. */
  label: string;
  via: Via;
  ip: string | null;
}

export const SYSTEM_CALLER: Caller = {
  billing: false,
  type: "system",
  id: null,
  label: "system",
  via: "system",
  ip: null,
};

export interface AuditEntryInput {
  action: string;
  organizationId?: string | null;
  projectId?: string | null;
  targetType?: string | null;
  targetId?: string | null;
  /** Changed fields, old and new role. Never tokens, keys or passwords. */
  meta?: Record<string, unknown>;
}

export type { AuditEntry };

/** Writes one audit row; pass the transaction that makes the change. */
export async function record(tx: DbOrTx, by: Caller, entry: AuditEntryInput): Promise<void> {
  await tx.insert(auditLog).values({
    id: newId(),
    actorType: by.type,
    actorId: by.id,
    actorLabel: by.label,
    via: by.via,
    organizationId: entry.organizationId ?? null,
    projectId: entry.projectId ?? null,
    action: entry.action,
    targetType: entry.targetType ?? null,
    targetId: entry.targetId ?? null,
    meta: entry.meta ?? {},
    ip: by.ip,
  });
}

export type AuditFilter =
  /** One organization's log, including what the instance admin did there. */
  | { organizationId: string }
  /** The instance log: rows with `via = 'instance'` or no organization. */
  | { instance: true };

export interface AuditPage {
  items: AuditEntry[];
  nextCursor: string | null;
}

const createdAtExact = exactTimestamp(auditLog.createdAt);

/** Newest first. `limit` 1–100, default 50. */
export async function list(
  db: DbOrTx,
  filter: AuditFilter,
  page: { cursor?: string | null; limit?: number } = {},
): Promise<AuditPage> {
  const limit = Math.min(Math.max(page.limit ?? 50, 1), 100);
  const conditions: SQL[] = [];
  if ("organizationId" in filter) {
    conditions.push(eq(auditLog.organizationId, filter.organizationId));
  } else {
    conditions.push(or(eq(auditLog.via, "instance"), isNull(auditLog.organizationId)) as SQL);
  }
  if (page.cursor) {
    conditions.push(afterCursor(auditLog.createdAt, auditLog.id, page.cursor));
  }
  const rows = await db
    .select({ ...getTableColumns(auditLog), createdAtExact })
    .from(auditLog)
    .where(and(...conditions))
    .orderBy(desc(auditLog.createdAt), desc(auditLog.id))
    .limit(limit + 1);
  const items = rows.slice(0, limit);
  const last = items[items.length - 1];
  return {
    items: items.map(({ createdAtExact: _, ...row }) => ({
      ...row,
      createdAt: row.createdAt.toISOString(),
      actorType: row.actorType as Caller["type"],
      via: row.via as Via,
      meta: row.meta as Record<string, unknown>,
    })),
    nextCursor:
      rows.length > limit && last ? encodeCursor({ at: last.createdAtExact, id: last.id }) : null,
  };
}
