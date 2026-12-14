import { type Db, schema } from "@overmark/db";
import { ApiError, type Resource } from "@overmark/shared";
import { eq, sql } from "drizzle-orm";
import { z } from "zod";
import { recheck } from "../permissions/recheck";
import { billingRow, DAY, entitlement } from "../plans";
import { type Caller, record } from "../services/audit";
import { listAll } from "../services/organizations";
import { live } from "./state";

const { organizationBilling: billing, user, organization } = schema;
const note = z
  .string()
  .trim()
  .min(1)
  .max(500)
  .regex(/^[^\p{Cc}]+$/u);
const until = z.iso
  .datetime()
  .transform((v) => new Date(v))
  .refine((v) => v.getTime() > Date.now());
export const adjustment = z.discriminatedUnion("action", [
  z.strictObject({
    action: z.literal("complimentary"),
    plan: z.enum(["studio", "agency"]),
    until,
    note,
  }),
  z.strictObject({ action: z.literal("extend"), until, note }),
  z.strictObject({ action: z.enum(["suspend", "resume"]), note }),
]);
export function adjust(
  db: Db,
  by: Caller,
  resource: Resource,
  id: string,
  change: z.infer<typeof adjustment>,
) {
  return db.transaction(async (tx) => {
    const [org] = await tx
      .select({ id: organization.id })
      .from(organization)
      .where(eq(organization.id, id))
      .for("key share");
    if (!org) throw new ApiError("not_found", "No such organization.");
    await recheck(tx, by, "instance.settings.update", resource);
    const row = await billingRow(tx, id, by.billing, "update");
    const now = new Date();
    let patch: Partial<typeof billing.$inferInsert>;
    switch (change.action) {
      case "complimentary":
        patch = {
          overridePlan: change.plan,
          overrideUntil: change.until,
          overrideNote: change.note,
        };
        break;
      case "extend":
        if (live(row) || row.plan || !row.trialEndsAt || change.until <= row.trialEndsAt)
          throw new ApiError("conflict", "Choose a later date for an existing trial.");
        patch = { status: "trialing", trialEndsAt: change.until, endedAt: null };
        break;
      default:
        if (Boolean(row.suspendedAt) === (change.action === "suspend"))
          throw new ApiError("conflict", "The suspension has changed.");
        patch = { suspendedAt: change.action === "suspend" ? now : null };
    }
    await tx
      .update(billing)
      .set({ ...patch, updatedAt: now })
      .where(eq(billing.organizationId, id));
    await record(
      tx,
      { ...by, via: "instance" },
      {
        organizationId: id,
        action: `instance.billing.${change.action}`,
        targetType: "organization",
        targetId: id,
        meta: { ...change },
      },
    );
  });
}

export async function listPlans(db: Db) {
  const orgs = await listAll(db);
  const rows = await db
    .select({
      row: billing,
      payer: user.name,
      storageBytes:
        sql<number>`(select coalesce(sum(a.size),0) from attachment a join project p on a.project_id=p.id where p.organization_id=organization_billing.organization_id)`.mapWith(
          Number,
        ),
    })
    .from(billing)
    .leftJoin(user, eq(user.id, billing.billingUserId));
  const byId = new Map(rows.map((r) => [r.row.organizationId, r]));
  const now = Date.now();
  return orgs.map((org) => {
    const data = byId.get(org.id);
    if (!data) return org;
    const { row, payer, storageBytes } = data;
    const { plan, access, reason } = entitlement(row, now);
    const expired =
      row.status === "trialing" && row.trialEndsAt && row.trialEndsAt.getTime() <= now;
    const end = expired ? row.trialEndsAt : row.endedAt;
    const override =
      row.overrideUntil && row.overrideUntil.getTime() > now ? row.overrideUntil : null;
    const retentionStart = end ? Math.max(end.getTime(), row.overrideUntil?.getTime() ?? 0) : null;
    return {
      ...org,
      billing: {
        plan,
        access,
        reason,
        payer,
        storageBytes,
        status: expired ? "ended" : row.status,
        trialEndsAt: row.trialEndsAt,
        currentPeriodEnd: row.currentPeriodEnd,
        overrideUntil: override,
        canExtend: !!row.trialEndsAt && !row.plan,
        deleteAfter:
          retentionStart && access === "read_only" && !override
            ? new Date(retentionStart + 90 * DAY)
            : null,
      },
    };
  });
}
