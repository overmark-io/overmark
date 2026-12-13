import { type DbOrTx, schema } from "@overmark/db";
import { ApiError } from "@overmark/shared";
import { eq } from "drizzle-orm";
import type { Config } from "../config";

// The only place that knows about plan limits (design §4.6). Billing itself comes later.

/** null = unlimited. */
export interface Limits {
  projects: number | null;
  members: number | null;
  apiKeys: number | null;
  /** Comments (threads) per project; null = unlimited, and creation then counts nothing. */
  commentsPerProject: number | null;
  /** Bytes of stored files per organization (screenshots design §3.5); null = unlimited. */
  storageBytes: number | null;
}

/**
 * Both methods read through `db`, which must be the caller's transaction when one is open:
 * reading through the pool from inside a transaction takes a second connection and can
 * exhaust the pool under load (review N1).
 */
export interface Plans {
  getLimits(db: DbOrTx, organizationId: string): Promise<Limits>;
  /** Throws 402 `plan_limit_reached` when adding one more would exceed the limit. */
  assertWithin(
    db: DbOrTx,
    organizationId: string,
    key: keyof Limits,
    currentCount: number,
  ): Promise<void>;
  /**
   * Throws 402 `plan_limit_reached` (details `{ limit, max, used }`) when `used + adding` would
   * exceed the limit; for byte quotas, where one write adds more than one.
   */
  assertRoom(
    db: DbOrTx,
    organizationId: string,
    key: "storageBytes",
    used: number,
    adding: number,
  ): Promise<void>;
}

const UNLIMITED: Limits = {
  projects: null,
  members: null,
  apiKeys: null,
  commentsPerProject: null,
  storageBytes: null,
};

export const PLAN_LIMITS: Record<string, Limits> = {
  free: UNLIMITED,
};

export function createPlans(config: Pick<Config, "billing">): Plans {
  const getLimits = async (db: DbOrTx, organizationId: string): Promise<Limits> => {
    if (!config.billing) return UNLIMITED;
    const [row] = await db
      .select({ metadata: schema.organization.metadata })
      .from(schema.organization)
      .where(eq(schema.organization.id, organizationId));
    const plan = parsePlan(row?.metadata ?? null);
    return PLAN_LIMITS[plan] ?? PLAN_LIMITS.free ?? UNLIMITED;
  };
  return {
    getLimits,
    async assertWithin(db, organizationId, key, currentCount) {
      const limit = (await getLimits(db, organizationId))[key];
      if (limit !== null && currentCount >= limit) {
        throw new ApiError("plan_limit_reached", `This plan allows at most ${limit} ${key}.`, {
          limit: key,
          max: limit,
        });
      }
    },
    async assertRoom(db, organizationId, key, used, adding) {
      const limit = (await getLimits(db, organizationId))[key];
      if (limit !== null && used + adding > limit) {
        throw new ApiError("plan_limit_reached", `This plan allows at most ${limit} ${key}.`, {
          limit: key,
          max: limit,
          used,
        });
      }
    },
  };
}

/** `organization.metadata` is Better Auth's free-form text column; the plan is its `plan` key. */
function parsePlan(metadata: string | null): string {
  if (!metadata) return "free";
  try {
    const plan = (JSON.parse(metadata) as { plan?: unknown }).plan;
    return typeof plan === "string" ? plan : "free";
  } catch {
    return "free";
  }
}
