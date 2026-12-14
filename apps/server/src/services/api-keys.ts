import { type Db, type DbOrTx, schema } from "@overmark/db";
import { ApiError } from "@overmark/shared";
import type { ApiKeySummary } from "@overmark/shared/types";
import { and, count, desc, eq, inArray, ne, sql } from "drizzle-orm";
import type { Auth } from "../auth/auth";
import { recheck } from "../permissions/recheck";
import type { Plans } from "../plans";
import { assertWritable } from "../plans";
import { type Caller, record } from "./audit";

// Organization API keys. The plugin generates, hashes and verifies them; scope lives in
// `metadata` (design §2.1). Listing and deleting are plain queries filtered by organization.

const { apikey, member, project } = schema;

export const API_KEY_NAME_MAX = 32;

export interface ApiKeyMetadata {
  projectIds: string[] | null;
  readOnly: boolean;
  createdBy: string | null;
}

export type { ApiKeySummary };

export interface CreateApiKeyInput {
  name: string;
  projectIds?: string[] | null;
  readOnly?: boolean;
  /** 1–365, or null/undefined for a key that never expires. */
  expiresInDays?: number | null;
}

/** Reads the scope from a key's metadata; tolerant of the plugin's string or object form. */
export function parseApiKeyMetadata(value: unknown): ApiKeyMetadata {
  let raw = value;
  if (typeof raw === "string") {
    try {
      raw = JSON.parse(raw);
    } catch {
      raw = null;
    }
  }
  const m = (raw ?? {}) as Partial<Record<keyof ApiKeyMetadata, unknown>>;
  return {
    projectIds:
      Array.isArray(m.projectIds) && m.projectIds.every((id) => typeof id === "string")
        ? (m.projectIds as string[])
        : null,
    readOnly: m.readOnly === true,
    createdBy: typeof m.createdBy === "string" ? m.createdBy : null,
  };
}

function toSummary(row: typeof apikey.$inferSelect): ApiKeySummary {
  const meta = parseApiKeyMetadata(row.metadata);
  return {
    id: row.id,
    name: row.name ?? "",
    start: row.start,
    projectIds: meta.projectIds,
    readOnly: meta.readOnly,
    createdBy: meta.createdBy,
    createdAt: row.createdAt.toISOString(),
    lastUsedAt: row.lastRequest?.toISOString() ?? null,
    expiresAt: row.expiresAt?.toISOString() ?? null,
  };
}

/**
 * Creates a key for the organization. Returns the clear `key` once; only its hash is stored.
 * The plugin requires a member allowed to create keys, so it is created in the owner's name;
 * the real actor is `by`, kept in `metadata.createdBy` and the audit log.
 */
export async function create(
  deps: { db: Db; auth: Auth; plans: Plans },
  by: Caller,
  organizationId: string,
  input: CreateApiKeyInput,
): Promise<{ apiKey: ApiKeySummary; key: string }> {
  const { db, auth, plans } = deps;
  const name = input.name.trim();
  if (name.length < 1 || name.length > API_KEY_NAME_MAX) {
    throw new ApiError("validation", `The name must be 1 to ${API_KEY_NAME_MAX} characters.`);
  }
  const expiresInDays = input.expiresInDays ?? null;
  if (
    expiresInDays !== null &&
    (!Number.isInteger(expiresInDays) || expiresInDays < 1 || expiresInDays > 365)
  ) {
    throw new ApiError("validation", "expiresInDays must be a whole number from 1 to 365.");
  }
  const projectIds = input.projectIds == null ? null : [...new Set(input.projectIds)];
  if (projectIds !== null) {
    if (projectIds.length === 0) {
      throw new ApiError("validation", "projectIds must name at least one project, or be null.");
    }
    const found = await db
      .select({ id: project.id })
      .from(project)
      .where(and(eq(project.organizationId, organizationId), inArray(project.id, projectIds)));
    if (found.length !== projectIds.length) {
      throw new ApiError("validation", "Every project must belong to this organization.", {
        field: "projectIds",
      });
    }
  }

  const metadata: ApiKeyMetadata = {
    projectIds,
    readOnly: input.readOnly ?? false,
    createdBy: by.type === "user" ? by.id : null,
  };

  // The plugin writes through its own adapter (a pool connection) and cannot join our
  // transaction. It must never be called while one of ours is open: with the pool full of
  // transactions waiting for the organization lock, the lock holder would wait for a
  // connection forever (review N1). So the key is created first, then one transaction locks the
  // organization, re-checks the caller's right (review N2), counts with the new key, checks the
  // plan and writes the audit row; if that transaction fails, the key is deleted again.
  const [owner] = await db
    .select({ userId: member.userId })
    .from(member)
    .where(and(eq(member.organizationId, organizationId), eq(member.role, "owner")));
  if (!owner) throw new ApiError("not_found", "No such organization.");
  if (by.billing) await assertWritable(db, organizationId, "org.apikey.manage", by.billing);
  const created = await auth.api.createApiKey({
    body: {
      name,
      organizationId,
      userId: owner.userId,
      metadata,
      expiresIn: expiresInDays === null ? null : expiresInDays * 86_400,
    },
  });
  try {
    return await db.transaction(async (tx) => {
      await tx.execute(sql`select 1 from "organization" where id = ${organizationId} for update`);
      await recheck(tx, by, "org.apikey.manage", { type: "organization", organizationId });
      // (`apikey.created_at` is Better Auth's column without a zone, written as UTC.)
      // Keys that count: every other key of the organization that was accepted (has its audit
      // row) or is older than a minute (left by a crash, D11). Keys of concurrent requests that
      // are still waiting for the lock above are neither, so the count cannot be raced.
      const [existing] = await tx
        .select({ n: count() })
        .from(apikey)
        .where(
          and(
            eq(apikey.referenceId, organizationId),
            ne(apikey.id, created.id),
            sql`(${apikey.createdAt} < (now() at time zone 'UTC') - interval '1 minute' or exists (
              select 1 from audit_log a
              where a.action = 'apikey.create' and a.target_id = ${apikey.id}))`,
          ),
        );
      await plans.assertWithin(tx, organizationId, "apiKeys", existing?.n ?? 0);
      const [row] = await tx.select().from(apikey).where(eq(apikey.id, created.id));
      if (!row) throw new Error("api key vanished after creation");
      await record(tx, by, {
        action: "apikey.create",
        organizationId,
        targetType: "api_key",
        targetId: row.id,
        meta: {
          name,
          projectIds,
          readOnly: metadata.readOnly,
          expiresAt: row.expiresAt?.toISOString() ?? null,
        },
      });
      return { apiKey: toSummary(row), key: created.key };
    });
  } catch (error) {
    await db.delete(apikey).where(eq(apikey.id, created.id));
    throw error;
  }
}

/** The organization's keys, newest first. Never contains a key or its hash. */
export async function list(db: DbOrTx, organizationId: string): Promise<ApiKeySummary[]> {
  const rows = await db
    .select()
    .from(apikey)
    .where(eq(apikey.referenceId, organizationId))
    .orderBy(desc(apikey.createdAt), desc(apikey.id));
  return rows.map(toSummary);
}

export async function remove(
  db: Db,
  by: Caller,
  organizationId: string,
  keyId: string,
): Promise<void> {
  await db.transaction(async (tx) => {
    await recheck(
      tx,
      by,
      "org.apikey.manage",
      { type: "organization", organizationId },
      { operation: "delete" },
    );
    const [row] = await tx
      .delete(apikey)
      .where(and(eq(apikey.id, keyId), eq(apikey.referenceId, organizationId)))
      .returning({ id: apikey.id, name: apikey.name });
    if (!row) throw new ApiError("not_found", "No such API key.");
    await record(tx, by, {
      action: "apikey.delete",
      organizationId,
      targetType: "api_key",
      targetId: row.id,
      meta: { name: row.name },
    });
  });
}
