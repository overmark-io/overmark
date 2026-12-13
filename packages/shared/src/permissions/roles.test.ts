import { describe, expect, it } from "vitest";
import { effectiveOrgRole, effectiveProjectRole, rank } from "./roles";

describe("roles", () => {
  it("ranks every role strictly in the design's order", () => {
    const order = [
      "reporter",
      "moderator",
      "project_admin",
      "org_admin",
      "org_owner",
      "instance_admin",
    ] as const;
    for (let i = 1; i < order.length; i++) {
      expect(rank(order[i] as (typeof order)[number])).toBeGreaterThan(
        rank(order[i - 1] as (typeof order)[number]),
      );
    }
  });

  it("maps stored roles to effective roles", () => {
    expect(effectiveOrgRole("owner")).toBe("org_owner");
    expect(effectiveOrgRole("admin")).toBe("org_admin");
    expect(effectiveProjectRole("admin")).toBe("project_admin");
    expect(effectiveProjectRole("moderator")).toBe("moderator");
    expect(effectiveProjectRole("reporter")).toBe("reporter");
  });
});
