import { schema } from "@overmark/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { billingRow, entitlement } from "../plans";
import { billingEnv } from "../test/cloud";
import { endpoint, fixture, postEvent } from "../test/fake-polar";
import { createRecordingMailer } from "../test/harness";
import { createWorld, type World } from "../test/world";
import { databaseReachable } from "../test-db";
import { listPlans } from "./admin";
import { trialNotices } from "./notices";

describe.skipIf(!(await databaseReachable()))("Polar webhook", () => {
  let w: World;
  beforeAll(async () => {
    w = await createWorld({ env: billingEnv });
  });
  afterAll(() => w.t.close());
  it("authenticates before recording, limits bytes, deduplicates parallel deliveries, orders microseconds and preserves other live subscriptions", async () => {
    const { t, O1, users } = w;
    const sub = { ...fixture(O1, users.owner.userId), modified_at: "2026-12-14T00:00:00.000002Z" };
    expect((await t.request(endpoint, { method: "POST", body: "{}" })).status).toBe(403);
    expect((await t.request(endpoint, { method: "POST", body: "a".repeat(262145) })).status).toBe(
      413,
    );
    const send = () => postEvent(t, sub, "parallel");
    expect((await Promise.all([send(), send()])).map((r) => r.status)).toEqual([202, 202]);
    expect(
      (
        await postEvent(
          t,
          { ...sub, modified_at: "2026-12-14T00:00:00.000001Z", status: "canceled" },
          "older",
        )
      ).status,
    ).toBe(202);
    expect((await postEvent(t, { ...sub, id: "other" }, "duplicate")).status).toBe(202);
    expect((await postEvent(t, fixture("unknown", users.owner.userId), "missing")).status).toBe(
      202,
    );
    expect((await postEvent(t, sub, "other", "other.event")).status).toBe(202);
    const rows = await t.db.select().from(schema.billingEvent);
    expect(rows).toHaveLength(5);
    expect(Object.fromEntries(rows.map((r) => [r.webhookId, r.outcome]))).toEqual({
      parallel: "applied",
      older: "stale",
      duplicate: "conflict",
      missing: "ignored",
      other: "ignored",
    });
    expect(await billingRow(t.db, O1, t.config.billing)).toMatchObject({
      status: "active",
      polarSubscriptionId: sub.id,
    });
  });
  it("does not restore a revoked subscription when its creation was delivered late", async () => {
    const sub = fixture(w.O2, w.users.xowner.userId);
    const ended = {
      ...sub,
      status: "canceled",
      modified_at: new Date(Date.now() + 1000).toISOString(),
    };
    expect((await postEvent(w.t, ended, "revoked", "subscription.revoked")).status).toBe(202);
    expect((await postEvent(w.t, sub, "early", "subscription.created")).status).toBe(202);
    expect(await billingRow(w.t.db, w.O2, w.t.config.billing)).toMatchObject({
      status: "trialing",
      plan: null,
      endedAt: null,
      polarSubscriptionId: sub.id,
    });
  });
  it("a failed card does not end the running trial or change its deadline", async () => {
    const world = await createWorld({ env: billingEnv });
    try {
      const { t, O1, users } = world;
      const sub = fixture(O1, users.owner.userId);
      const row = () => billingRow(t.db, O1, t.config.billing);
      const trial = await row();
      let revision = Date.now();
      for (const status of ["incomplete", "incomplete_expired", "unpaid", "canceled"]) {
        const event = { ...sub, status, modified_at: new Date(++revision).toISOString() };
        expect((await postEvent(t, event)).status).toBe(202);
        const after = await row();
        expect(after).toMatchObject({
          status: "trialing",
          plan: null,
          interval: null,
          endedAt: null,
          billingUserId: null,
          trialEndsAt: trial.trialEndsAt,
          polarSubscriptionId: status === "incomplete" ? null : sub.id,
        });
        expect(entitlement(after)).toMatchObject({ plan: "trial", access: "full" });
        expect(entitlement({ ...after, status: "ended" }).reason).toBe("trial_ended");
      }
      expect(
        (
          await postEvent(t, {
            ...sub,
            id: "paid",
            modified_at: new Date(++revision).toISOString(),
          })
        ).status,
      ).toBe(202);
      expect(await row()).toMatchObject({ status: "active", polarSubscriptionId: "paid" });
    } finally {
      await world.t.close();
    }
  });
  it("a failed first payment after trial expiry preserves retention and extension eligibility", async () => {
    const world = await createWorld({ env: billingEnv });
    try {
      const { t, O1, users } = world;
      const mail = createRecordingMailer();
      const row = () => billingRow(t.db, O1, t.config.billing);
      const end = (await row()).trialEndsAt as Date;
      const tick = (at: Date) =>
        trialNotices(t.db, mail, t.config.publicUrl, billingEnv.INSTANCE_ADMIN_EMAIL, at);
      const admin = async () => (await listPlans(t.db)).find((org) => org.id === O1);
      await tick(end);
      expect(await admin()).toMatchObject({ billing: { canExtend: true } });
      const before = await row();
      expect(before).toMatchObject({ status: "ended", endedAt: end, plan: null });
      const failed = new Date(end.getTime() + 60000);
      const sub = fixture(O1, users.owner.userId);
      expect(
        (
          await postEvent(t, {
            ...sub,
            status: "incomplete_expired",
            ended_at: failed.toISOString(),
            modified_at: failed.toISOString(),
          })
        ).status,
      ).toBe(202);
      await tick(failed);
      expect(await row()).toMatchObject({
        status: before.status,
        endedAt: before.endedAt,
        plan: null,
        polarSubscriptionId: sub.id,
      });
      expect(await admin()).toMatchObject({ billing: { canExtend: true } });
      expect(mail.sent).not.toContainEqual(
        expect.objectContaining({
          payload: expect.objectContaining({ kind: "subscription_ended" }),
        }),
      );
    } finally {
      await world.t.close();
    }
  });
  it("returns 500 on database failure", async () => {
    await w.t.db.$client.end();
    expect((await postEvent(w.t, {})).status).toBe(500);
  });
});
