import { schema } from "@overmark/db";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestApp, type SignedIn, type TestApp } from "../test/harness";
import { insertProject, userCaller } from "../test/helpers";
import { databaseReachable } from "../test-db";
import * as branding from "./branding";
import { OVERMARK_BRANDING, resolveBranding } from "./branding";
import * as organizations from "./organizations";

const reachable = await databaseReachable();
const PUBLIC = { publicUrl: "http://localhost:3100" };

describe.skipIf(!reachable)("branding", () => {
  let t: TestApp;
  let owner: SignedIn;
  let orgId: string;
  let otherOrgId: string;
  let projectId: string;
  let bareProjectId: string;
  let otherProjectId: string;

  beforeAll(async () => {
    t = await createTestApp();
    owner = await t.user("owner@x.test");
    orgId = (await organizations.create(t.db, by(), { name: "Acme" }, owner.userId)).id;
    otherOrgId = (await organizations.create(t.db, by(), { name: "Other" }, owner.userId)).id;
    projectId = await insertProject(t.db, orgId, "Site");
    bareProjectId = await insertProject(t.db, orgId, "Bare");
    otherProjectId = await insertProject(t.db, otherOrgId, "Elsewhere");
  });
  afterAll(() => t?.close());

  const by = () => userCaller(owner.userId, "owner@x.test");
  const put = (...args: Parameters<typeof branding.put> extends [...infer A, string] ? A : never) =>
    branding.put(...args, PUBLIC.publicUrl);

  it("defaults to Overmark's branding without ids, and for an organization without a row", async () => {
    expect(await resolveBranding(t.db, {}, PUBLIC)).toEqual(OVERMARK_BRANDING);
    expect(await resolveBranding(t.db, { organizationId: orgId }, PUBLIC)).toEqual(
      OVERMARK_BRANDING,
    );
    expect(await resolveBranding(t.db, { projectId }, PUBLIC)).toEqual(OVERMARK_BRANDING);
  });

  it("uses the organization's row for the organization and its projects", async () => {
    await put(
      t.db,
      by(),
      { organizationId: orgId },
      {
        brandName: "Acme Studio",
        color: "#7c3aed",
      },
    );
    const expected = { brandName: "Acme Studio", color: "#7C3AED", logoUrl: null };
    expect(await resolveBranding(t.db, { organizationId: orgId }, PUBLIC)).toEqual(expected);
    expect(await resolveBranding(t.db, { organizationId: orgId, projectId }, PUBLIC)).toEqual(
      expected,
    );
    expect(await resolveBranding(t.db, { projectId }, PUBLIC)).toEqual(expected);
    // Another organization is unaffected.
    expect(await resolveBranding(t.db, { organizationId: otherOrgId }, PUBLIC)).toEqual(
      OVERMARK_BRANDING,
    );
  });

  it("lets a project override the color and inherit the name, field by field", async () => {
    const view = await put(t.db, by(), { organizationId: orgId, projectId }, { color: "#FACC15" });
    expect(view).toEqual({
      branding: { brandName: null, color: "#FACC15", logoUrl: null, logo: null },
      resolved: { brandName: "Acme Studio", color: "#FACC15", logoUrl: null },
    });
    expect(await resolveBranding(t.db, { organizationId: orgId, projectId }, PUBLIC)).toEqual(
      view.resolved,
    );
    expect(await resolveBranding(t.db, { projectId: bareProjectId }, PUBLIC)).toEqual({
      brandName: "Acme Studio",
      color: "#7C3AED",
      logoUrl: null,
    });
  });

  it("mixes project, organization and default fields", async () => {
    // Organization sets only a name; the project only a color; logo falls to the default.
    await put(t.db, by(), { organizationId: otherOrgId }, { brandName: "Other Co" });
    await put(
      t.db,
      by(),
      { organizationId: otherOrgId, projectId: otherProjectId },
      { color: "#10B981" },
    );
    expect(await resolveBranding(t.db, { projectId: otherProjectId }, PUBLIC)).toEqual({
      brandName: "Other Co",
      color: "#10B981",
      logoUrl: null,
    });
    expect(await resolveBranding(t.db, { organizationId: otherOrgId }, PUBLIC)).toEqual({
      brandName: "Other Co",
      color: OVERMARK_BRANDING.color,
      logoUrl: null,
    });
  });

  it("null clears a field back to inheriting; absent fields stay", async () => {
    await put(t.db, by(), { organizationId: orgId, projectId }, { color: null });
    const view = await branding.get(t.db, { organizationId: orgId, projectId }, PUBLIC.publicUrl);
    expect(view.branding).toEqual({ brandName: null, color: null, logoUrl: null, logo: null });
    expect(view.resolved.color).toBe("#7C3AED");
    const org = await branding.get(t.db, { organizationId: orgId }, PUBLIC.publicUrl);
    expect(org.branding.brandName).toBe("Acme Studio");
  });

  it("writes one row per target and an org.branding audit entry per change", async () => {
    const rows = await t.db
      .select()
      .from(schema.branding)
      .where(eq(schema.branding.organizationId, orgId));
    expect(rows).toHaveLength(2);
    const audits = await t.db
      .select()
      .from(schema.auditLog)
      .where(eq(schema.auditLog.organizationId, orgId))
      .orderBy(schema.auditLog.createdAt);
    const brandingAudits = audits.filter((a) => a.action === "org.branding");
    expect(brandingAudits).toHaveLength(3);
    expect(brandingAudits[0]?.meta).toEqual({
      changed: {
        brandName: { from: null, to: "Acme Studio" },
        color: { from: null, to: "#7C3AED" },
      },
    });
    // No change, no audit row.
    await put(t.db, by(), { organizationId: orgId }, { brandName: "Acme Studio" });
    const after = await t.db
      .select()
      .from(schema.auditLog)
      .where(eq(schema.auditLog.organizationId, orgId));
    expect(after.filter((a) => a.action === "org.branding")).toHaveLength(3);
  });

  it("refuses bad values and a project of another organization", async () => {
    await expect(
      put(t.db, by(), { organizationId: orgId }, { color: "blue" }),
    ).rejects.toMatchObject({ code: "validation" });
    await expect(
      put(t.db, by(), { organizationId: orgId }, { brandName: "x".repeat(61) }),
    ).rejects.toMatchObject({ code: "validation" });
    await expect(
      put(t.db, by(), { organizationId: orgId }, { brandName: "   " }),
    ).rejects.toMatchObject({ code: "validation" });
    await expect(
      put(t.db, by(), { organizationId: orgId, projectId: otherProjectId }, { color: "#000000" }),
    ).rejects.toMatchObject({ code: "not_found" });
    await expect(
      branding.get(t.db, { organizationId: orgId, projectId: otherProjectId }, PUBLIC.publicUrl),
    ).rejects.toMatchObject({ code: "not_found" });
  });
});
