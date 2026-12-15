import { type Db, type DbOrTx, schema } from "@overmark/db";
import { CLOUD_TERMS_URL, PLAN_PRICES } from "@overmark/shared";
import { and, desc, eq, gt, inArray, isNotNull, lte, or } from "drizzle-orm";
import type { Config } from "../config";
import type { Price } from "../mail/templates/billing";
import type { Mailer } from "../mail/types";
import { type BillingRow, DAY } from "../plans";

const {
  organizationBilling: billing,
  billingNotice,
  checkoutConsent,
  member,
  user,
  organization,
} = schema;
type Plan = keyof typeof PLAN_PRICES;
type Interval = "month" | "year";
export interface BillingMail {
  mailer: Mailer;
  publicUrl: string;
  termsUrl: string;
}
export const termsUrl = (config: Pick<Config, "legal">) => config.legal?.terms ?? CLOUD_TERMS_URL;
/** Marks a notice as sent; false when it already was. The row outlives the outbox's 30 days. */
async function markNotice(tx: DbOrTx, organizationId: string, kind: string, periodKey: string) {
  const [marked] = await tx
    .insert(billingNotice)
    .values({ organizationId, kind, periodKey, sentAt: new Date() })
    .onConflictDoNothing()
    .returning();
  return !!marked;
}
/** The organization's name and its owner and, if someone else, the payer. */
async function billingRecipients(tx: DbOrTx, organizationId: string, payer: string | null) {
  const [owner] = await tx
    .select({ id: member.userId, name: organization.name })
    .from(member)
    .innerJoin(organization, eq(organization.id, member.organizationId))
    .where(and(eq(member.organizationId, organizationId), eq(member.role, "owner")));
  if (!owner) throw new Error("Missing organization owner");
  const people = await tx
    .select({ id: user.id, email: user.email })
    .from(user)
    .where(inArray(user.id, [owner.id, payer ?? owner.id]));
  return {
    name: owner.name,
    recipients: people.map((p) => ({ to: p.email, isPayer: p.id === payer })),
  };
}
/** What Polar said the subscription costs per period; the list price only if it said nothing. */
function priceOf(row: BillingRow, plan: Plan, interval: Interval): Price {
  if (row.priceAmount != null && row.priceCurrency)
    return { amount: row.priceAmount, currency: row.priceCurrency };
  return { amount: PLAN_PRICES[plan][interval] * 100, currency: "usd" };
}
/** Once per subscription, when it first becomes active. Runs in the transaction that applied it. */
export async function subscriptionStarted(
  tx: DbOrTx,
  before: BillingRow,
  after: BillingRow,
  mail: BillingMail,
) {
  const { plan, interval, polarSubscriptionId: id } = after;
  if (!mail.mailer.enabled || after.status !== "active" || !plan || !interval || !id) return;
  const wasLive =
    before.polarSubscriptionId === id &&
    !!before.plan &&
    (before.status === "active" || before.status === "past_due");
  if (wasLive) return;
  if (!(await markNotice(tx, after.organizationId, "subscription_started", id))) return;
  const { name, recipients } = await billingRecipients(
    tx,
    after.organizationId,
    after.billingUserId,
  );
  const [consent] = after.billingUserId
    ? await tx
        .select({ at: checkoutConsent.consentedAt, wording: checkoutConsent.wording })
        .from(checkoutConsent)
        .where(
          and(
            eq(checkoutConsent.organizationId, after.organizationId),
            eq(checkoutConsent.userId, after.billingUserId),
          ),
        )
        .orderBy(desc(checkoutConsent.consentedAt))
        .limit(1)
    : [];
  for (const { to, isPayer } of recipients)
    await mail.mailer.send(
      {
        to,
        organizationId: after.organizationId,
        template: "subscription-started",
        payload: {
          organizationName: name,
          plan,
          interval,
          price: priceOf(after, plan, interval),
          isPayer,
          renewsAt: after.currentPeriodEnd?.toISOString() ?? null,
          consent: consent ? { at: consent.at.toISOString(), wording: consent.wording } : null,
          termsUrl: mail.termsUrl,
          url: `${mail.publicUrl}/o/${after.organizationId}/settings/billing`,
        },
      },
      tx,
    );
}
/** Sent 15 days ahead so a late tick still meets the terms' "at least 14 days". */
export const RENEWAL_NOTICE_DAYS = 15;
/** Yearly plans that will renew: active, not set to cancel. Once per renewal date. */
export async function renewalReminders(db: Db, mail: BillingMail, now = new Date()) {
  if (!mail.mailer.enabled) return;
  const due = and(
    eq(billing.status, "active"),
    eq(billing.interval, "year"),
    eq(billing.cancelAtPeriodEnd, false),
    isNotNull(billing.polarSubscriptionId),
    isNotNull(billing.plan),
    gt(billing.currentPeriodEnd, now),
    lte(billing.currentPeriodEnd, new Date(now.getTime() + RENEWAL_NOTICE_DAYS * DAY)),
  );
  const rows = await db.select({ id: billing.organizationId }).from(billing).where(due);
  for (const { id } of rows)
    await db.transaction(async (tx) => {
      const [row] = await tx
        .select()
        .from(billing)
        .where(and(eq(billing.organizationId, id), due))
        .for("update");
      if (!row?.plan || !row.currentPeriodEnd) return;
      const renewsAt = row.currentPeriodEnd.toISOString();
      if (!(await markNotice(tx, id, "renewal_reminder", renewsAt))) return;
      const next = new Date(row.currentPeriodEnd);
      next.setUTCFullYear(next.getUTCFullYear() + 1);
      const { name, recipients } = await billingRecipients(tx, id, row.billingUserId);
      for (const { to, isPayer } of recipients)
        await mail.mailer.send(
          {
            to,
            organizationId: id,
            template: "renewal-reminder",
            payload: {
              organizationName: name,
              plan: row.plan,
              price: priceOf(row, row.plan, "year"),
              isPayer,
              renewsAt,
              nextPeriodEnd: next.toISOString(),
              termsUrl: mail.termsUrl,
              url: `${mail.publicUrl}/o/${id}/settings/billing`,
            },
          },
          tx,
        );
    });
}
/** The short tick expires trials. The daily tick also handles retention. Queue and mark in
 * the same transaction so neither a concurrent tick nor a provider update can double-send. */
export async function trialNotices(
  db: Db,
  mailer: Mailer,
  publicUrl: string,
  adminEmail: string,
  now = new Date(),
  retention = true,
) {
  if (!mailer.enabled) return;
  const due = or(
    and(
      eq(billing.status, "trialing"),
      lte(billing.trialEndsAt, new Date(now.getTime() + 2 * DAY)),
    ),
    retention ? eq(billing.status, "ended") : undefined,
  );
  const rows = await db.select({ id: billing.organizationId }).from(billing).where(due);
  for (const { id } of rows)
    await db.transaction(async (tx) => {
      const [row] = await tx
        .select()
        .from(billing)
        .where(and(eq(billing.organizationId, id), due))
        .for("update");
      if (!row) return;
      const end = row.status === "trialing" ? row.trialEndsAt : row.endedAt;
      if (!end) return;
      if (row.status === "trialing" && end <= now)
        await tx
          .update(billing)
          .set({ status: "ended", endedAt: end, updatedAt: now })
          .where(eq(billing.organizationId, id));
      if (row.suspendedAt || (row.overridePlan && (!row.overrideUntil || row.overrideUntil > now)))
        return;
      const effectiveEnd = row.overrideUntil && row.overrideUntil > end ? row.overrideUntil : end;
      const age = (now.getTime() - effectiveEnd.getTime()) / DAY;
      const kind =
        age >= 83
          ? "deletion"
          : age >= 60
            ? "reminder"
            : age < 0
              ? "trial_ending"
              : row.plan
                ? "subscription_ended"
                : row.trialEndsAt
                  ? "trial_ended"
                  : "no_plan";
      const endsAt = effectiveEnd.toISOString();
      const mark = async (notice: string) => {
        const [marked] = await tx
          .insert(billingNotice)
          .values({ organizationId: id, kind: notice, periodKey: endsAt, sentAt: now })
          .onConflictDoNothing()
          .returning();
        return !!marked;
      };
      const notify = await mark(kind);
      const reminder = age >= 110 ? "admin_110" : "admin_90";
      const notifyAdmin = retention && age >= 90 && (await mark(reminder));
      if (!notify && !notifyAdmin) return;
      const [owner] = await tx
        .select({ id: member.userId, name: organization.name })
        .from(member)
        .innerJoin(organization, eq(organization.id, member.organizationId))
        .where(and(eq(member.organizationId, id), eq(member.role, "owner")));
      if (!owner) throw new Error("Missing organization owner");
      if (notifyAdmin) {
        await mailer.send(
          {
            to: adminEmail,
            template: "trial",
            payload: {
              kind: reminder,
              organizationName: owner.name,
              endsAt,
              ended: true,
              url: `${publicUrl}/admin/organizations`,
            },
          },
          tx,
        );
      }
      if (!notify) return;
      const recipients = await tx
        .select({ email: user.email })
        .from(user)
        .where(inArray(user.id, [owner.id, row.billingUserId ?? owner.id]));
      for (const { email } of recipients)
        await mailer.send(
          {
            to: email,
            organizationId: id,
            template: "trial",
            payload: {
              kind,
              organizationName: owner.name,
              url: `${publicUrl}/o/${id}/settings/billing`,
              endsAt,
              ended: age >= 0,
            },
          },
          tx,
        );
    });
}
