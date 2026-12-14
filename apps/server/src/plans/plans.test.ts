import { createHmac } from "node:crypto";
import { type DbOrTx, schema } from "@overmark/db";
import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { expireEvidence } from "../billing/jobs";
import { trialNotices } from "../billing/notices";
import { billingEnv } from "../test/cloud";
import { createRecordingMailer, createTestApp, jsonHeaders, testConfig } from "../test/harness";
import { databaseReachable } from "../test-db";
import { billingRow, createPlans, DAY, entitlement, PLAN_LIMITS } from ".";

describe("plans", () => {
  it("with billing off, everything is unlimited and nothing touches the database", async () => {
    const plans = createPlans({ billing: false });
    expect(await plans.getLimits({} as DbOrTx, "org")).toEqual({
      projects: null,
      members: null,
      apiKeys: null,
      commentsPerProject: null,
      storageBytes: null,
    });
    await expect(
      plans.assertWithin({} as DbOrTx, "org", "projects", 1_000_000),
    ).resolves.toBeUndefined();
  });
});

describe.skipIf(!(await databaseReachable()))("seven-day trials", () => {
  it("grants once per normalized email, even after deletion; resolves precedence and sends each notice once", async () => {
    const t = await createTestApp({ env: billingEnv });
    try {
      await t.user("root@x.test");
      const a = await t.user("a+extra@x.test"),
        b = await t.user("A@x.test");
      const create = async (cookie: string, name: string) => {
        const r = await t.request("/api/v1/organizations", {
          method: "POST",
          headers: jsonHeaders({ cookie }),
          body: JSON.stringify({ name }),
        });
        expect(r.status).toBe(201);
        return ((await r.json()) as { organization: { id: string } }).organization.id;
      };
      const before = Date.now();
      const id = await create(a.cookie, "Trial");
      const row = await billingRow(t.db, id, t.config.billing);
      const end = row.trialEndsAt?.getTime() ?? 0;
      expect(end).toBeGreaterThanOrEqual(before + 7 * DAY);
      expect(end).toBeLessThanOrEqual(Date.now() + 7 * DAY);
      expect(entitlement(row, end - 1)).toMatchObject({ plan: "trial", access: "full" });
      expect(entitlement(row, end).reason).toBe("trial_ended");
      const override = {
        ...row,
        overridePlan: "agency" as const,
        overrideUntil: new Date(end + 1),
      };
      expect(entitlement(override, end)).toMatchObject({ access: "full", plan: "agency" });
      expect(entitlement(override, end + 1).reason).toBe("trial_ended");
      expect(entitlement({ ...override, suspendedAt: new Date() }, end).reason).toBe("suspended");
      const mail = createRecordingMailer();
      const tick = (at: number) =>
        trialNotices(t.db, mail, t.config.publicUrl, billingEnv.INSTANCE_ADMIN_EMAIL, new Date(at));
      await tick(end - 2 * DAY - 1);
      expect(mail.sent).toHaveLength(0);
      await Promise.all([tick(end - 2 * DAY), tick(end - 2 * DAY)]);
      expect(mail.sent).toHaveLength(1);
      await tick(end);
      await tick(end + 1);
      expect(mail.sent).toMatchObject([
        { template: "trial", payload: { ended: false } },
        { template: "trial", payload: { ended: true } },
      ]);
      expect((await billingRow(t.db, id, t.config.billing)).status).toBe("ended");
      for (const n of [60, 83]) await Promise.all([tick(end + n * DAY), tick(end + n * DAY)]);
      expect(mail.sent.slice(2)).toMatchObject([
        { payload: { kind: "reminder" } },
        { payload: { kind: "deletion" } },
      ]);
      for (const n of [89, 90, 109, 110, 111])
        await Promise.all([tick(end + n * DAY), tick(end + n * DAY)]);
      expect(mail.sent.slice(4)).toMatchObject(
        ["admin_90", "admin_110"].map((kind) => ({
          to: billingEnv.INSTANCE_ADMIN_EMAIL,
          payload: { kind, organizationName: "Trial" },
        })),
      );
      expect(
        (
          await t.request(`/api/v1/organizations/${id}`, {
            method: "DELETE",
            headers: jsonHeaders({ cookie: a.cookie }),
          })
        ).status,
      ).toBe(204);
      const second = await create(b.cookie, "Again");
      expect(entitlement(await billingRow(t.db, second, t.config.billing)).reason).toBe("no_plan");
      const hash = createHmac("sha256", Buffer.from(billingEnv.OVERMARK_TRIAL_LEDGER_KEY, "hex"))
        .update("a@x.test")
        .digest("hex");
      expect(await t.db.select().from(schema.billingTrial)).toMatchObject([
        { emailHash: hash, userId: a.userId, organizationId: id },
      ]);
      await t.db.execute(
        sql`update billing_trial set created_at=now()-interval '2 years'+interval '1 day'`,
      );
      await expireEvidence(t.db);
      expect(await t.db.select().from(schema.billingTrial)).toHaveLength(1);
      await t.db.execute(sql`update billing_trial set created_at=now()-interval '2 years'`);
      await expireEvidence(t.db);
      expect(await t.db.select().from(schema.billingTrial)).toHaveLength(0);
      await t.db
        .update(schema.organizationBilling)
        .set({ plan: "studio", billingUserId: a.userId, endedAt: new Date(end) });
      await Promise.all([tick(end), tick(end)]);
      expect(mail.sent.slice(6)).toMatchObject([
        { payload: { kind: "subscription_ended" } },
        { payload: { kind: "subscription_ended" } },
      ]);
      expect(new Set(mail.sent.slice(6).map((m) => m.to))).toEqual(
        new Set(["a+extra@x.test", "a@x.test"]),
      );
      const more = await Promise.all(
        [1, 2, 3].map((n) =>
          t.request("/api/v1/organizations", {
            method: "POST",
            headers: jsonHeaders({ cookie: b.cookie }),
            body: JSON.stringify({ name: `Team ${n}` }),
          }),
        ),
      );
      expect(more.map((r) => r.status).sort()).toEqual([201, 201, 402]);
    } finally {
      await t.close();
    }
  });
  it("counts used bytes and initializes a pre-billing organization lazily", async () => {
    const t = await createTestApp();
    try {
      const { cookie } = await t.user("old@x.test");
      const res = await t.request("/api/v1/organizations", {
        method: "POST",
        headers: jsonHeaders({ cookie }),
        body: JSON.stringify({ name: "Existing" }),
      });
      const {
        organization: { id },
      } = (await res.json()) as { organization: { id: string } };
      expect(await t.db.select().from(schema.organizationBilling)).toEqual([]);
      const plans = createPlans(testConfig(billingEnv));
      const max = PLAN_LIMITS.trial.storageBytes;
      await plans.assertRoom(t.db, id, "storageBytes", max - 10, 10);
      await expect(plans.assertRoom(t.db, id, "storageBytes", max - 9, 10)).rejects.toMatchObject({
        code: "plan_limit_reached",
        details: { limit: "storageBytes", max, used: max - 9 },
      });
    } finally {
      await t.close();
    }
  });
});
