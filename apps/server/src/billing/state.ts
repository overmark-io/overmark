import { type DbOrTx, schema } from "@overmark/db";
import { eq, sql } from "drizzle-orm";
import type { PolarConfig } from "../config";
import type { Logger } from "../logger";
import { type BillingRow, billingRow } from "../plans";
import { safeError } from "../safe-error";
import { type BillingMail, subscriptionStarted } from "./notices";
import type { Subscription } from "./polar";

const { organizationBilling: billing, organization, user } = schema;
export const live = (row: BillingRow) =>
  row.polarSubscriptionId !== null && (row.status === "active" || row.status === "past_due");
export function productFor(config: PolarConfig, id: string) {
  for (const plan of ["studio", "agency"] as const)
    for (const interval of ["month", "year"] as const)
      if (config.products[plan][interval] === id) return { plan, interval };
  return null;
}
export type Outcome = typeof schema.billingEvent.$inferSelect.outcome;
/** Serialized with deletion and competing deliveries. No provider or pool call in here. */
export async function applySubscription(
  tx: DbOrTx,
  sub: Subscription,
  config: PolarConfig,
  logger: Logger,
  /** Queues the "subscription started" mail in this transaction; omitted, nothing is sent. */
  mail?: BillingMail,
): Promise<Outcome> {
  const orgId = sub.metadata.organization_id;
  const product = productFor(config, sub.product_id);
  // No provider-side trials. An unfinished checkout must not consume the app trial.
  if (!orgId || !product || sub.status === "incomplete" || sub.status === "trialing")
    return "ignored";
  const [org] = await tx
    .select({ id: organization.id })
    .from(organization)
    .where(eq(organization.id, orgId))
    .for("key share");
  if (!org) return "ignored";
  const row = await billingRow(tx, orgId, config, "update");
  const modified = sub.modified_at ?? sub.created_at;
  const status = sub.status === "active" || sub.status === "past_due" ? sub.status : "ended";
  const different = row.polarSubscriptionId !== sub.id;
  if (different) {
    // A provider-side metadata change cannot move a subscription to a different tenant.
    const [bound] = await tx
      .select({ id: billing.organizationId })
      .from(billing)
      .where(eq(billing.polarSubscriptionId, sub.id));
    if (bound) {
      logger.error(
        { orgId, subscriptionId: sub.id },
        "Polar subscription already belongs to another organization",
      );
      return "conflict";
    }
  }
  if (live(row) && different) {
    if (status === "ended") return "ignored";
    logger.error(
      { orgId, subscriptionId: sub.id },
      "Conflicting live Polar subscription; review and refund manually",
    );
    return "conflict";
  }
  if (row.polarModifiedAt) {
    const [rev] = await tx.execute<{ stale: boolean }>(
      sql`select ${modified}::timestamptz <= ${row.polarModifiedAt}::timestamptz as stale`,
    );
    if (rev?.stale) return "stale";
  }
  // A revocation may arrive before the creation event. Remember it so that an older
  // active snapshot cannot later restore access. Never displace a different paid history.
  if (different && status === "ended" && row.polarSubscriptionId && row.plan) return "ignored";
  const external = sub.customer.external_id;
  const [payer] = external
    ? await tx.select({ id: user.id }).from(user).where(eq(user.id, external)).for("key share")
    : [];
  if (different && !payer) return "ignored";
  if (!row.plan && status === "ended") {
    // A failed first payment is not a cancellation of the app trial. Keep only the
    // revision guard, including on later terminal updates to this same checkout.
    await tx
      .update(billing)
      .set({ polarSubscriptionId: sub.id, polarModifiedAt: modified })
      .where(eq(billing.organizationId, orgId));
    return "applied";
  }
  const at = new Date(modified);
  await tx
    .update(billing)
    .set({
      ...product,
      status,
      polarSubscriptionId: sub.id,
      polarModifiedAt: modified,
      billingUserId: payer?.id ?? row.billingUserId,
      currentPeriodEnd: sub.current_period_end ? new Date(sub.current_period_end) : null,
      cancelAtPeriodEnd: sub.cancel_at_period_end,
      priceAmount: sub.amount != null && sub.currency ? sub.amount : null,
      priceCurrency: sub.amount != null && sub.currency ? sub.currency : null,
      pastDueAt:
        status === "past_due"
          ? sub.past_due_at
            ? new Date(sub.past_due_at)
            : (row.pastDueAt ?? at)
          : null,
      endedAt:
        status === "ended" ? (sub.ended_at ? new Date(sub.ended_at) : (row.endedAt ?? at)) : null,
      updatedAt: new Date(),
    })
    .where(eq(billing.organizationId, orgId));
  if (mail) {
    const [after] = await tx.select().from(billing).where(eq(billing.organizationId, orgId));
    // A savepoint: a failing mail is logged and must not cost the customer their paid access.
    if (after)
      await tx
        .transaction((sp) => subscriptionStarted(sp, row, after, mail))
        .catch((error: unknown) =>
          logger.error(
            { orgId, subscriptionId: sub.id, err: safeError(error) },
            "Could not queue the subscription started mail",
          ),
        );
  }
  return "applied";
}
