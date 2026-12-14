import { pino } from "pino";
import { describe, expect, it } from "vitest";
import { billingRow, DAY, entitlement } from "../plans";
import { billingEnv } from "../test/cloud";
import { fixture } from "../test/fake-polar";
import { createWorld } from "../test/world";
import { databaseReachable } from "../test-db";
import { applySubscription } from "./state";

describe.skipIf(!(await databaseReachable()))("Polar states", () => {
  it("never grants provider trials or incompletes, keeps cancellation until revocation and grants exactly seven days of grace", async () => {
    const w = await createWorld({ env: billingEnv });
    try {
      const { t, O1 } = w,
        config = t.config.polar;
      if (!config) throw new Error("No config");
      const sub = fixture(O1, w.users.owner.userId);
      const now = Date.now();
      let revision = now;
      const expected = {
        incomplete: null,
        trialing: null,
        active: "active",
        past_due: "past_due",
        canceled: "ended",
        unpaid: "ended",
        paused: "ended",
        incomplete_expired: "ended",
        trial_ended: "ended",
      };
      for (const status of Object.keys(expected) as (keyof typeof expected)[]) {
        const outcome = await t.db.transaction((tx) =>
          applySubscription(
            tx,
            {
              ...sub,
              status,
              cancel_at_period_end: status === "active",
              modified_at: new Date(++revision).toISOString(),
              past_due_at: status === "past_due" ? new Date(now).toISOString() : null,
            },
            config,
            pino({ level: "silent" }),
          ),
        );
        expect(outcome).toBe(expected[status] ? "applied" : "ignored");
        const row = await billingRow(t.db, O1, t.config.billing);
        expect(row.status).toBe(expected[status] ?? "trialing");
        if (status === "active") expect(entitlement(row).access).toBe("full");
        if (status === "past_due") {
          expect(entitlement(row, now + 7 * DAY - 1).access).toBe("full");
          expect(entitlement(row, now + 7 * DAY).reason).toBe("past_due");
        }
        if (expected[status] === "ended") expect(entitlement(row).reason).toBe("canceled");
      }
    } finally {
      await w.t.close();
    }
  });
});
