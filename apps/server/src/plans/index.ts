import { type DbOrTx, schema } from "@overmark/db";
import { type Action, ApiError, READ_ONLY } from "@overmark/shared";
import { and, eq } from "drizzle-orm";
import type { Config } from "../config";

// The only place that knows about plan limits (design §4.6).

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

export const DAY = 86400000;
const GB = 1024 ** 3;
export const PLAN_LIMITS = {
  free: UNLIMITED,
  trial: { ...UNLIMITED, projects: 5, storageBytes: GB },
  studio: { ...UNLIMITED, projects: 5, storageBytes: 10 * GB },
  agency: { ...UNLIMITED, projects: 50, storageBytes: 50 * GB },
};
const { organizationBilling: billing, billingTrial, member, user } = schema;
export type BillingRow = typeof billing.$inferSelect;
export type Reason = "trial_ended" | "canceled" | "past_due" | "suspended" | "no_plan";
export function entitlement(row: BillingRow, now = Date.now()) {
  const override =
    row.overridePlan && (!row.overrideUntil || row.overrideUntil.getTime() > now)
      ? row.overridePlan
      : null;
  const plan = override ?? row.plan ?? (row.trialEndsAt ? "trial" : "free");
  let reason: Reason | null = null;
  if (row.suspendedAt) reason = "suspended";
  else if (!override) {
    switch (row.status) {
      case "trialing":
        if (!row.trialEndsAt || row.trialEndsAt.getTime() <= now) reason = "trial_ended";
        break;
      case "active":
        if (!row.plan) reason = "no_plan";
        break;
      case "past_due":
        if (!row.pastDueAt || row.pastDueAt.getTime() + 7 * DAY <= now) reason = "past_due";
        break;
      case "ended":
        reason = row.plan ? "canceled" : row.trialEndsAt ? "trial_ended" : "no_plan";
    }
  }
  return {
    plan,
    limits: PLAN_LIMITS[plan],
    access: reason ? ("read_only" as const) : ("full" as const),
    reason,
  };
}

/** A pre-billing organization gets its own grace period even if the owner has others. */
export async function startTrial(
  db: DbOrTx,
  organizationId: string,
  context: Config["billing"],
  existing = false,
) {
  const [owner] = await db
    .select({ email: user.email, userId: user.id })
    .from(member)
    .innerJoin(user, eq(member.userId, user.id))
    .where(and(eq(member.organizationId, organizationId), eq(member.role, "owner")));
  if (!owner) throw new ApiError("not_found", "No such organization.");
  const normalized = owner.email
    .trim()
    .toLowerCase()
    .replace(/\+[^@]*@/, "@");
  if (!context) throw new Error("Trial requires billing configuration");
  const emailHash = context.trialDigest(normalized);
  const [claimed] = await db
    .insert(billingTrial)
    .values({ emailHash, userId: owner.userId, organizationId })
    .onConflictDoNothing()
    .returning();
  const now = new Date();
  await db
    .insert(billing)
    .values({
      organizationId,
      ...(claimed || existing
        ? { status: "trialing" as const, trialEndsAt: new Date(now.getTime() + 7 * DAY) }
        : { status: "ended" as const, endedAt: now }),
    })
    .onConflictDoNothing();
}

export async function billingRow(
  db: DbOrTx,
  organizationId: string,
  context: Config["billing"],
  lock?: "share" | "update",
): Promise<BillingRow> {
  const read = () => {
    const q = db.select().from(billing).where(eq(billing.organizationId, organizationId));
    return lock ? q.for(lock) : q;
  };
  const [row] = await read();
  if (row) return row;
  await startTrial(db, organizationId, context, true);
  const [created] = await read();
  if (!created) throw new ApiError("not_found", "No such organization.");
  return created;
}
export async function getEntitlement(
  db: DbOrTx,
  organizationId: string,
  context: Config["billing"],
) {
  return entitlement(await billingRow(db, organizationId, context));
}

export async function assertWritable(
  tx: DbOrTx,
  organizationId: string,
  action: Action,
  context: Config["billing"],
) {
  if (READ_ONLY[action] === "allowed") return;
  const { reason } = entitlement(await billingRow(tx, organizationId, context, "share"));
  if (reason)
    throw new ApiError(
      "subscription_required",
      "This organization is read-only. Check billing with its owner.",
      { reason },
    );
}

export function createPlans(config: Pick<Config, "billing">) {
  const getLimits = async (db: DbOrTx, id: string): Promise<Limits> =>
    config.billing ? (await getEntitlement(db, id, config.billing)).limits : UNLIMITED;
  async function assertRoom(
    db: DbOrTx,
    id: string,
    limit: keyof Limits,
    used: number,
    adding: number,
  ) {
    const max = (await getLimits(db, id))[limit];
    if (max !== null && used + adding > max)
      throw new ApiError(
        "plan_limit_reached",
        `This plan allows ${max} ${limit}; ${used} used. Delete some or upgrade.`,
        { limit, max, used },
      );
  }
  return {
    getLimits,
    assertRoom,
    assertWithin: (db, id, key, used) => assertRoom(db, id, key, used, 1),
  } satisfies Plans;
}
