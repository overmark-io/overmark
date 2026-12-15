import { setTimeout as wait } from "node:timers/promises";
import { type Db, schema } from "@overmark/db";
import { and, eq, gte, inArray, isNull, lt, notInArray, or } from "drizzle-orm";
import type { Logger } from "../logger";
import { DAY } from "../plans";
import type { BillingMail } from "./notices";
import type { Polar } from "./polar";
import { applySubscription } from "./state";

const { billingEvent, checkoutConsent, organization, organizationBilling: billing } = schema;
export async function reconcile(
  db: Db,
  polar: Polar,
  logger: Logger,
  signal?: AbortSignal,
  mail?: BillingMail,
) {
  await db
    .delete(billingEvent)
    .where(lt(billingEvent.receivedAt, new Date(Date.now() - 180 * DAY)));
  const rows = await db
    .select({ id: billing.polarSubscriptionId, org: billing.organizationId })
    .from(billing)
    .where(inArray(billing.status, ["active", "past_due"]));
  for (const { id, org } of rows) {
    if (signal?.aborted) return;
    if (!id) continue;
    try {
      const sub = await polar.get(id);
      if (sub.id !== id || sub.metadata.organization_id !== org)
        throw new Error("Subscription mismatch");
      const outcome = await db.transaction((tx) =>
        applySubscription(tx, sub, polar.config, logger, mail),
      );
      if (outcome !== "stale") logger.error({ org, outcome }, "Polar subscription out of sync");
    } catch {
      logger.error({ org }, "Could not reconcile Polar subscription");
    }
    await wait(500, undefined, { signal });
  }
  // The first webhook might never have reached us. Consent outlives the org, so only
  // check current tenants. Do not let a failed or pending checkout mask a later one.
  const recent = await db
    .select({ id: checkoutConsent.checkoutId, org: organization.id, user: checkoutConsent.userId })
    .from(checkoutConsent)
    .innerJoin(organization, eq(organization.id, checkoutConsent.organizationId))
    .leftJoin(billing, eq(billing.organizationId, organization.id))
    .where(
      and(
        gte(checkoutConsent.consentedAt, new Date(Date.now() - 2 * DAY)),
        or(isNull(billing.polarSubscriptionId), notInArray(billing.status, ["active", "past_due"])),
      ),
    );
  for (const { id, org, user } of recent) {
    if (signal?.aborted) return;
    try {
      const result = await checkCheckout(db, polar, logger, id, org, user, mail);
      if (result === "applied") logger.error({ org }, "Recovered missing Polar subscription");
    } catch {
      logger.error({ org }, "Could not reconcile Polar checkout");
    }
    await wait(500, undefined, { signal });
  }
}

async function checkCheckout(
  db: Db,
  polar: Polar,
  logger: Logger,
  id: string,
  org: string,
  user: string,
  mail?: BillingMail,
) {
  const checkout = await polar.getCheckout(id);
  if (checkout.status !== "succeeded") return;
  if (
    checkout.id !== id ||
    !checkout.subscription_id ||
    checkout.metadata.organization_id !== org ||
    checkout.external_customer_id !== user
  )
    throw new Error("Checkout mismatch");
  const sub = await polar.get(checkout.subscription_id);
  if (
    sub.metadata.organization_id !== org ||
    sub.customer.external_id !== user ||
    sub.id !== checkout.subscription_id
  )
    throw new Error("Subscription mismatch");
  return db.transaction((tx) => applySubscription(tx, sub, polar.config, logger, mail));
}

/** A redirect only triggers a server-to-server lookup. Coalesce polling, bound memory and
 * never use one organization's checkout to update another. */
export function checkoutLookup(db: Db, polar: Polar, logger: Logger, mail?: BillingMail) {
  const seen = new Map<string, { pending: Promise<void>; retryAt: number }>();
  return (id: string, org: string, user: string, charge: () => void) => {
    const key = `${org}:${user}:${id}`;
    const known = seen.get(key);
    const now = Date.now();
    if (known && now < known.retryAt) return known.pending;
    charge();
    if (!known && seen.size >= 5000) seen.delete(seen.keys().next().value as string);
    // Share in-flight requests and applied results. Space retries even on provider errors.
    const entry = {
      retryAt: Infinity,
      pending: checkCheckout(db, polar, logger, id, org, user, mail)
        .catch(() => {
          logger.warn({ org }, "Unable to confirm Polar checkout");
        })
        .then((outcome) => {
          if (outcome !== "applied") entry.retryAt = now + 5000;
        }),
    };
    seen.set(key, entry);
    return entry.pending;
  };
}
