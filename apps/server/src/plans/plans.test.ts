import type { DbOrTx } from "@overmark/db";
import { describe, expect, it } from "vitest";
import { createPlans, PLAN_LIMITS } from ".";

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

describe("assertRoom (screenshots design §3.5)", () => {
  const UNLIMITED_LIMITS = {
    projects: null,
    members: null,
    apiKeys: null,
    commentsPerProject: null,
    storageBytes: null,
  };

  it("unlimited plans never refuse", async () => {
    const plans = createPlans({ billing: false });
    await expect(
      plans.assertRoom({} as DbOrTx, "org", "storageBytes", 1e12, 1e9),
    ).resolves.toBeUndefined();
  });

  it("refuses only when used + adding exceeds the limit, with details", async () => {
    const plans = createPlans({ billing: true });
    // The organization row as getLimits reads it: plan "tiny".
    const db = {
      select: () => ({
        from: () => ({ where: async () => [{ metadata: JSON.stringify({ plan: "tiny" }) }] }),
      }),
    } as unknown as DbOrTx;
    PLAN_LIMITS.tiny = { ...UNLIMITED_LIMITS, storageBytes: 100 };
    try {
      await expect(plans.assertRoom(db, "org", "storageBytes", 60, 40)).resolves.toBeUndefined();
      await expect(plans.assertRoom(db, "org", "storageBytes", 61, 40)).rejects.toMatchObject({
        code: "plan_limit_reached",
        details: { limit: "storageBytes", max: 100, used: 61 },
      });
      await expect(plans.assertRoom(db, "org", "storageBytes", 0, 101)).rejects.toMatchObject({
        code: "plan_limit_reached",
      });
    } finally {
      delete PLAN_LIMITS.tiny;
    }
  });
});
