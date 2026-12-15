import { schema } from "@overmark/db";
import { CHECKOUT_CONSENT } from "@overmark/shared";
import { eq } from "drizzle-orm";
import { pino } from "pino";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { billingRow, DAY } from "../plans";
import { billingEnv } from "../test/cloud";
import { fixture, postEvent } from "../test/fake-polar";
import type { RecordingMailer } from "../test/harness";
import { createWorld, type World } from "../test/world";
import { databaseReachable } from "../test-db";
import { renewalReminders, termsUrl } from "./notices";

const { organizationBilling: billing, billingNotice } = schema;

describe.skipIf(!(await databaseReachable()))("Billing mails", () => {
  let w: World;
  let mailer: RecordingMailer;
  beforeAll(async () => {
    w = await createWorld({ env: billingEnv });
    // Users are created with email off (no verification step); billing mail is recorded.
    w.t = w.t.rebuild({ email: true });
    mailer = w.t.mailer as RecordingMailer;
  });
  afterAll(() => w.t.close());
  const of = (template: string) => mailer.sent.filter((m) => m.template === template);

  it("sends 'subscription started' once to owner and payer, across replays, updates and recovery", async () => {
    const { t, O1, users } = w;
    const payer = users.orgAdmin;
    const consentedAt = new Date("2026-12-15T09:30:00Z");
    await t.db.insert(schema.checkoutConsent).values({
      checkoutId: "co_1",
      organizationId: O1,
      userId: payer.userId,
      plan: "studio",
      interval: "year",
      wording: CHECKOUT_CONSENT,
      consentedAt,
    });
    const sub = {
      ...fixture(O1, payer.userId),
      product_id: billingEnv.POLAR_PRODUCT_STUDIO_YEAR,
      modified_at: new Date().toISOString(),
      // A 20% discount: the mail quotes what Polar charges, not the list price.
      amount: 15200,
      currency: "USD",
    };
    let revision = Date.now();
    const at = () => new Date(++revision).toISOString();
    expect((await postEvent(t, sub, "first", "subscription.created")).status).toBe(202);
    const started = of("subscription-started");
    expect(started.map((m) => m.to).sort()).toEqual(["orgadmin@x.test", "owner@x.test"].sort());
    expect(started.find((m) => m.to === "owner@x.test")?.payload).toMatchObject({
      isPayer: false,
    });
    expect(started.find((m) => m.to === "orgadmin@x.test")).toMatchObject({
      organizationId: O1,
      payload: {
        organizationName: "Org One",
        plan: "studio",
        interval: "year",
        price: { amount: 15200, currency: "usd" },
        isPayer: true,
        renewsAt: sub.current_period_end,
        consent: { at: consentedAt.toISOString(), wording: CHECKOUT_CONSENT },
        termsUrl: termsUrl(t.config),
        url: `${t.config.publicUrl}/o/${O1}/settings/billing`,
      },
    });
    // Replayed delivery, a later update, a failed renewal and its recovery: no second mail.
    expect((await postEvent(t, sub, "first", "subscription.created")).status).toBe(202);
    expect((await postEvent(t, { ...sub, modified_at: at() })).status).toBe(202);
    await postEvent(t, { ...sub, status: "past_due", past_due_at: at(), modified_at: at() });
    await postEvent(t, { ...sub, modified_at: at() });
    expect(of("subscription-started")).toHaveLength(2);
    expect(
      await t.db.select().from(billingNotice).where(eq(billingNotice.organizationId, O1)),
    ).toMatchObject([
      { kind: "subscription_started", periodKey: sub.id, sentAt: expect.any(Date) },
    ]);
  });

  it("a failing 'subscription started' mail is logged and still grants the subscription", async () => {
    const { O2, users } = w;
    const lines: string[] = [];
    const logger = pino({ level: "error" }, { write: (line) => void lines.push(line) });
    const t = w.t.rebuild({ logger });
    const failing = t.mailer as RecordingMailer;
    const send = failing.send;
    failing.send = async () => {
      throw new Error("outbox insert failed");
    };
    try {
      const sub = { ...fixture(O2, users.xowner.userId), modified_at: new Date().toISOString() };
      expect((await postEvent(t, sub)).status).toBe(202);
      expect(await billingRow(t.db, O2, t.config.billing)).toMatchObject({
        status: "active",
        polarSubscriptionId: sub.id,
        plan: "studio",
      });
      // The savepoint rolled back the notice too, so nothing claims the mail went out.
      expect(
        await t.db.select().from(billingNotice).where(eq(billingNotice.organizationId, O2)),
      ).toEqual([]);
      expect(lines.join("")).toContain("Could not queue the subscription started mail");
      expect(lines.join("")).toContain("outbox insert failed");
    } finally {
      failing.send = send;
      await t.db
        .update(billing)
        .set({ status: "trialing", plan: null, interval: null, polarSubscriptionId: null })
        .where(eq(billing.organizationId, O2));
    }
  });

  it("does not send 'subscription started' for a subscription that is not active", async () => {
    const { t, O2, users } = w;
    const before = mailer.sent.length;
    const sub = fixture(O2, users.xowner.userId);
    await postEvent(t, { ...sub, status: "incomplete", modified_at: new Date().toISOString() });
    expect(mailer.sent.length).toBe(before);
  });

  it("reminds once per yearly renewal, 15 days ahead, never for monthly or cancelling plans", async () => {
    const { t, O1 } = w;
    const mail = { mailer, publicUrl: t.config.publicUrl, termsUrl: termsUrl(t.config) };
    const now = new Date("2027-03-01T12:00:00Z");
    const renews = new Date(now.getTime() + 20 * DAY);
    const set = (values: Partial<typeof billing.$inferInsert>) =>
      t.db.update(billing).set(values).where(eq(billing.organizationId, O1));
    // Without an amount from Polar the reminder falls back to the list price.
    await set({
      status: "active",
      interval: "year",
      currentPeriodEnd: renews,
      priceAmount: null,
      priceCurrency: null,
    });
    const reminders = () => of("renewal-reminder");
    const tick = (at: number) => renewalReminders(t.db, mail, new Date(at));

    await tick(renews.getTime() - 15 * DAY - 60000);
    expect(reminders()).toHaveLength(0);
    await set({ interval: "month" });
    await tick(renews.getTime() - 15 * DAY);
    expect(reminders()).toHaveLength(0);
    await set({ interval: "year", cancelAtPeriodEnd: true });
    await tick(renews.getTime() - 15 * DAY);
    expect(reminders()).toHaveLength(0);
    await set({ cancelAtPeriodEnd: false });
    await tick(renews.getTime() - 15 * DAY);
    expect(
      reminders()
        .map((m) => m.to)
        .sort(),
    ).toEqual(["orgadmin@x.test", "owner@x.test"].sort());
    expect(reminders().find((m) => m.to === "owner@x.test")?.payload).toMatchObject({
      isPayer: false,
    });
    expect(reminders().find((m) => m.to === "orgadmin@x.test")).toMatchObject({
      organizationId: O1,
      payload: {
        organizationName: "Org One",
        plan: "studio",
        price: { amount: 19000, currency: "usd" },
        isPayer: true,
        renewsAt: renews.toISOString(),
        nextPeriodEnd: new Date("2028-03-21T12:00:00Z").toISOString(),
      },
    });
    // Later ticks in the same period, concurrent or not, do nothing.
    await Promise.all([tick(renews.getTime() - 14 * DAY), tick(renews.getTime() - DAY)]);
    expect(reminders()).toHaveLength(2);
    // Past the period end nothing is due; the next yearly period gets its own reminder.
    await tick(renews.getTime() + 1000);
    expect(reminders()).toHaveLength(2);
    const next = new Date("2028-03-21T12:00:00Z");
    await set({ currentPeriodEnd: next, priceAmount: 17100, priceCurrency: "eur" });
    await tick(next.getTime() - 15 * DAY);
    expect(reminders()).toHaveLength(4);
    expect(reminders()[3]?.payload).toMatchObject({ price: { amount: 17100, currency: "eur" } });
    // A past-due subscription is not reminded.
    await set({ status: "past_due", currentPeriodEnd: new Date(next.getTime() + 365 * DAY) });
    await tick(next.getTime() + 355 * DAY);
    expect(reminders()).toHaveLength(4);
  });
});
