import { schema } from "@overmark/db";
import { CHECKOUT_CONSENT } from "@overmark/shared";
import { eq, sql } from "drizzle-orm";
import { pino } from "pino";
import { describe, expect, it, vi } from "vitest";
import { DEFAULT_RATE_LIMITS } from "../http/rate-limit";
import { billingRow } from "../plans";
import { startStorageGc } from "../storage/gc";
import { billingEnv } from "../test/cloud";
import { fakePolar, fixture, postEvent } from "../test/fake-polar";
import { insertProject } from "../test/helpers";
import { makePng } from "../test/images";
import { createWorld, uploadImage } from "../test/world";
import { databaseReachable } from "../test-db";
import { expireEvidence } from "./jobs";
import { reconcile } from "./reconcile";

it("stores the business-only consent sentence verbatim", () => {
  expect(CHECKOUT_CONSENT).toBe(
    "I’m buying Overmark Cloud for a business, not as a consumer, and I agree to the Terms.",
  );
});

describe.skipIf(!(await databaseReachable()))("Billing routes", () => {
  it("reconciles a lost first webhook without a browser return and skips old checkouts", async () => {
    const w = await createWorld();
    try {
      const {
        O1,
        users: { owner },
      } = w;
      const { fake, polar } = fakePolar(fixture(O1, owner.userId));
      const log: string[] = [];
      const logger = pino(
        { level: "error" },
        {
          write: (line) => {
            log.push(line);
          },
        },
      );
      w.t = w.t.rebuild({ env: billingEnv, polar, logger });
      expect(
        (
          await w.call(owner, "POST", `/organizations/${O1}/billing/checkout`, {
            plan: "studio",
            interval: "month",
            consent: CHECKOUT_CONSENT,
          })
        ).status,
      ).toBe(200);
      const db = w.t.db;
      await db.execute(
        sql`insert into checkout_consent select 'expired',organization_id,user_id,plan,interval,wording,now()-interval '49 hours' from checkout_consent`,
      );
      expect(await db.select().from(schema.billingEvent)).toEqual([]);
      await reconcile(db, polar, logger);
      expect(await billingRow(db, O1, w.t.config.billing)).toMatchObject({
        status: "active",
        polarSubscriptionId: fake.sub.id,
        billingUserId: owner.userId,
      });
      expect(fake.calls.filter((c) => c.method === "GET").map((c) => c.path)).toEqual([
        `/checkouts/${fake.checkoutId}`,
        `/subscriptions/${fake.sub.id}`,
      ]);
      expect(log.join("")).toContain("Recovered missing Polar subscription");
    } finally {
      await w.t.close();
    }
  });
  it("logs only schema paths for malformed subscribed events and retries pending returns", async () => {
    const w = await createWorld();
    try {
      const {
        O1,
        users: { owner },
      } = w;
      const { fake, polar } = fakePolar(fixture(O1, owner.userId));
      const log: string[] = [];
      const logger = pino(
        { level: "error" },
        {
          write: (line) => {
            log.push(line);
          },
        },
      );
      w.t = w.t.rebuild({ env: billingEnv, polar, logger, rateLimits: DEFAULT_RATE_LIMITS });
      const malformed = { ...fake.sub, status: "private-status", customer: { external_id: 123 } };
      expect((await postEvent(w.t, malformed, "bad")).status).toBe(202);
      expect((await postEvent(w.t, malformed, "unrelated", "order.created")).status).toBe(202);
      expect(log).toHaveLength(1);
      expect(JSON.parse(log.join(""))).toMatchObject({
        level: 50,
        type: "subscription.updated",
        paths: ["status", "customer.external_id"],
      });
      expect(log.join("")).not.toContain("private-status");
      const back = async () =>
        (
          await w.call(owner, "GET", `/organizations/${O1}/billing?checkout_id=${fake.checkoutId}`)
        ).json();
      fake.checkoutStatus = "confirmed";
      const start = Date.now();
      const clock = vi.spyOn(Date, "now");
      try {
        for (let poll = 0; poll < 8; poll++) {
          clock.mockReturnValue(start + 4000 * poll);
          expect(await back()).toMatchObject({ status: "trialing" });
        }
        clock.mockReturnValue(start + 30000);
        for (let click = 0; click < 12; click++)
          expect(await back()).toMatchObject({ status: "trialing" });
        expect(fake.calls).toHaveLength(5);
        clock.mockReturnValue(start + 35000);
        fake.checkoutStatus = "succeeded";
        expect(await back()).toMatchObject({ status: "active" });
        expect(await back()).toMatchObject({ status: "active" });
        expect(fake.calls).toHaveLength(7);
      } finally {
        clock.mockRestore();
      }
    } finally {
      await w.t.close();
    }
  });
  it("only the owner can act, only the payer gets a portal, checkout needs server confirmation, changes check usage and URL secrets stay out of logs", async () => {
    let log = "";
    const logger = pino(
      { level: "info" },
      {
        write: (chunk) => {
          log += chunk;
        },
      },
    );
    const w = await createWorld();
    try {
      const {
        users: { owner, orgAdmin },
        O1,
        call,
      } = w;
      const { fake, polar } = fakePolar(fixture(O1, owner.userId));
      const path = `/organizations/${O1}/billing`,
        choice = { plan: "studio", interval: "month" },
        checkout = { ...choice, consent: CHECKOUT_CONSENT };
      const post = (action: string, body?: unknown) =>
        call(owner, "POST", `${path}/${action}`, body, { "x-forwarded-for": "203.0.113.5" });
      expect((await call(owner, "GET", path)).status).toBe(404);
      expect((await postEvent(w.t, fake.sub)).status).toBe(404);
      w.t = w.t.rebuild({
        env: { ...billingEnv, OVERMARK_TERMS_UPDATED: "2026-12-15" },
        polar,
        logger,
      });
      expect(await (await call(orgAdmin, "GET", path)).json()).toMatchObject({
        plan: "trial",
        canManage: false,
      });
      for (const action of ["checkout", "plan", "portal"])
        expect(
          (
            await call(
              orgAdmin,
              "POST",
              `${path}/${action}`,
              action === "checkout" ? checkout : choice,
            )
          ).status,
        ).toBe(403);
      expect(fake.calls).toHaveLength(0);
      for (const invalid of [choice, { ...choice, consent: false }, { ...choice, consent: "" }])
        expect((await post("checkout", invalid)).status).toBe(400);
      // A dashboard showing other wording (or an old bundle sending `true`) must reload.
      for (const stale of [true, CHECKOUT_CONSENT.replace("Terms", "terms")]) {
        const res = await post("checkout", { ...choice, consent: stale });
        expect(res.status).toBe(409);
        expect(await res.json()).toMatchObject({
          error: { code: "conflict", details: { reason: "consent_changed" } },
        });
      }
      expect(fake.calls).toHaveLength(0);
      expect(await w.t.db.select().from(schema.checkoutConsent)).toEqual([]);
      fake.retry = true;
      expect(await (await post("checkout", checkout)).json()).toEqual({
        url: "https://sandbox.polar.sh/checkout-private",
      });
      expect(await w.t.db.select().from(schema.checkoutConsent)).toMatchObject([
        {
          checkoutId: fake.checkoutId,
          organizationId: O1,
          userId: owner.userId,
          ...choice,
          consentedAt: expect.any(Date),
          wording: CHECKOUT_CONSENT,
          termsVersion: "2026-12-15",
        },
      ]);
      expect(fake.calls).toHaveLength(2);
      expect(fake.calls[0]?.headers.get("Polar-Version")).toBe("2026-10");
      expect(fake.calls[0]?.body).toMatchObject({
        products: [billingEnv.POLAR_PRODUCT_STUDIO_MONTH],
        metadata: { organization_id: O1 },
        customer_ip_address: "203.0.113.5",
        external_customer_id: owner.userId,
        success_url: `http://localhost:3100/o/${O1}/settings/billing?checkout_id={CHECKOUT_ID}`,
      });
      const back = () => call(owner, "GET", `${path}?checkout_id=${fake.checkoutId}`);
      for (const res of await Promise.all([back(), back()]))
        expect(await res.json()).toMatchObject({
          plan: "studio",
          status: "active",
          payer: { id: owner.userId },
          canManage: true,
        });
      expect(fake.calls.filter((c) => c.method === "GET")).toHaveLength(2);
      expect((await post("checkout", checkout)).status).toBe(409);
      expect(await (await post("portal")).json()).toMatchObject({
        url: "https://sandbox.polar.sh/portal-private",
      });
      expect((await post("plan", { plan: "agency", interval: "year" })).status).toBe(204);
      expect(fake.calls.at(-1)?.body.proration_behavior).toBe("invoice");
      for (let i = 0; i < 4; i++) await insertProject(w.t.db, O1);
      const blocked = await post("plan", choice);
      expect(blocked.status).toBe(409);
      expect(await blocked.json()).toMatchObject({
        error: { details: { limit: "projects", max: 5, used: 6 } },
      });
      await call(owner, "DELETE", `/projects/${w.P2}`);
      expect((await post("plan", choice)).status).toBe(204);
      expect(fake.calls.at(-1)?.body.proration_behavior).toBe("prorate");
      const limit = await call(owner, "POST", `/organizations/${O1}/projects`, { name: "Six" });
      expect(limit.status).toBe(402);
      expect(await limit.json()).toMatchObject({
        error: { code: "plan_limit_reached", details: { limit: "projects", max: 5, used: 5 } },
      });
      expect(
        (await call(owner, "POST", `/organizations/${O1}/transfer`, { userId: orgAdmin.userId }))
          .status,
      ).toBe(200);
      const count = fake.calls.length;
      const plan = await call(orgAdmin, "POST", `${path}/plan`, {
        plan: "agency",
        interval: "month",
      });
      expect(plan.status).toBe(403);
      expect(await plan.json()).toMatchObject({ error: { details: { payerName: "Owner" } } });
      expect(fake.calls).toHaveLength(count);
      const portal = await call(orgAdmin, "POST", `${path}/portal`);
      expect(portal.status).toBe(403);
      expect(await portal.json()).toMatchObject({ error: { details: { payerName: "Owner" } } });
      expect(
        (await call(orgAdmin, "DELETE", `/organizations/${O1}/members/${owner.userId}`)).status,
      ).toBe(409);
      fake.sub = {
        ...fake.sub,
        modified_at: new Date(Date.now() + 60000).toISOString(),
        cancel_at_period_end: true,
      };
      await reconcile(w.t.db, polar, logger);
      expect((await billingRow(w.t.db, O1, w.t.config.billing)).cancelAtPeriodEnd).toBe(true);
      expect(
        (await call(orgAdmin, "DELETE", `/organizations/${O1}/members/${owner.userId}`)).status,
      ).toBe(200);
      const image = await uploadImage(w, orgAdmin, w.P1, makePng(32, 32));
      const [stored] = await w.t.db
        .select()
        .from(schema.attachment)
        .where(eq(schema.attachment.id, image));
      if (!stored) throw new Error("missing screenshot");
      fake.fail = true;
      expect((await call(orgAdmin, "DELETE", `/organizations/${O1}`)).status).toBe(502);
      expect((await call(orgAdmin, "GET", path)).status).toBe(200);
      fake.fail = false;
      expect((await call(orgAdmin, "DELETE", `/organizations/${O1}`)).status).toBe(204);
      expect(
        await w.t.db
          .select()
          .from(schema.organizationBilling)
          .where(eq(schema.organizationBilling.organizationId, O1)),
      ).toHaveLength(0);
      expect(fake.calls.at(-1)?.method).toBe("DELETE");
      expect(await w.t.db.select().from(schema.storageDeletion)).toMatchObject([
        { storageKey: stored.storageKey },
      ]);
      const gc = startStorageGc({ db: w.t.db, storage: w.t.storage, logger, listen: false });
      try {
        await gc.run();
        expect(await w.t.storage.get(stored.storageKey)).toBeNull();
        expect(await w.t.db.select().from(schema.storageDeletion)).toHaveLength(0);
      } finally {
        await gc.stop();
      }
      await w.t.db.delete(schema.user).where(eq(schema.user.id, owner.userId));
      await w.t.db.execute(
        sql`update checkout_consent set consented_at=now()-interval '6 years'+interval '1 day'`,
      );
      await expireEvidence(w.t.db);
      expect(await w.t.db.select().from(schema.checkoutConsent)).toMatchObject([
        {
          userId: owner.userId,
          organizationId: O1,
          checkoutId: fake.checkoutId,
          wording: CHECKOUT_CONSENT,
        },
      ]);
      await w.t.db.execute(sql`update checkout_consent set consented_at=now()-interval '6 years'`);
      await expireEvidence(w.t.db);
      expect(await w.t.db.select().from(schema.checkoutConsent)).toHaveLength(0);
      expect(log).not.toMatch(/private|test-token/);
    } finally {
      await w.t.close();
    }
  });
});
