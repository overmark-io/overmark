import { newId, schema } from "@overmark/db";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPlans } from "../plans";
import { createTestApp, type SignedIn, type TestApp } from "../test/harness";
import { insertInvite, insertProject, serviceDeps, userCaller } from "../test/helpers";
import { databaseReachable } from "../test-db";
import * as apiKeys from "./api-keys";
import * as organizations from "./organizations";

const reachable = await databaseReachable();

describe("slugify", () => {
  it.each([
    ["Acme", "acme"],
    ["Acme & Co. GmbH", "acme-co-gmbh"],
    ["Café Zürich", "cafe-zurich"],
    ["  --  ", "org"],
    ["x".repeat(60), "x".repeat(40)],
  ])("%s → %s", (name, slug) => {
    expect(organizations.slugify(name)).toBe(slug);
    expect(organizations.SLUG_PATTERN.test(slug)).toBe(true);
  });
});

describe.skipIf(!reachable)("organizations", () => {
  let t: TestApp;
  let owner: SignedIn;
  let admin: SignedIn;
  let outsider: SignedIn;

  beforeAll(async () => {
    t = await createTestApp({ openSignup: true });
    owner = await t.user("owner@x.test");
    admin = await t.user("admin@x.test");
    outsider = await t.user("outsider@x.test");
  });
  afterAll(() => t?.close());

  const by = () => userCaller(owner.userId, "owner@x.test");
  const memberRows = (orgId: string) =>
    t.db.select().from(schema.member).where(eq(schema.member.organizationId, orgId));

  it("makes the creator the owner and derives the slug", async () => {
    const org = await organizations.create(t.db, by(), { name: "Acme Inc" }, owner.userId);
    expect(org).toMatchObject({ name: "Acme Inc", slug: "acme-inc" });
    expect(await memberRows(org.id)).toEqual([
      expect.objectContaining({ userId: owner.userId, role: "owner" }),
    ]);
    expect(await organizations.listForUser(t.db, owner.userId)).toEqual([
      expect.objectContaining({ id: org.id, role: "owner" }),
    ]);
  });

  it("suffixes a derived slug that is taken, refuses an explicit one with slug_taken", async () => {
    const second = await organizations.create(t.db, by(), { name: "Acme Inc" }, owner.userId);
    expect(second.slug).toMatch(/^acme-inc-[a-z0-9_-]{6}$/);
    await expect(
      organizations.create(t.db, by(), { name: "Other", slug: "acme-inc" }, owner.userId),
    ).rejects.toMatchObject({ code: "slug_taken" });
    await expect(
      organizations.create(t.db, by(), { name: "Bad", slug: "-bad-" }, owner.userId),
    ).rejects.toMatchObject({ code: "validation" });
    await expect(
      organizations.create(t.db, by(), { name: " " }, owner.userId),
    ).rejects.toMatchObject({
      code: "validation",
    });
  });

  it("the database refuses a second owner", async () => {
    const org = await organizations.create(t.db, by(), { name: "Two Owners" }, owner.userId);
    await expect(
      t.db.insert(schema.member).values({
        id: newId(),
        organizationId: org.id,
        userId: admin.userId,
        role: "owner",
        createdAt: new Date(),
      }),
    ).rejects.toMatchObject({
      cause: expect.objectContaining({ constraint_name: "member_one_owner_idx" }),
    });
  });

  it("addMember adds an admin once", async () => {
    const org = await organizations.create(t.db, by(), { name: "Members" }, owner.userId);
    expect(await organizations.addMember(t.db, org.id, admin.userId)).toBe(true);
    expect(await organizations.addMember(t.db, org.id, admin.userId)).toBe(false);
    const members = await organizations.listMembers(t.db, org.id);
    expect(members.map((m) => [m.email, m.role])).toEqual([
      ["owner@x.test", "owner"],
      ["admin@x.test", "admin"],
    ]);
  });

  it("removeMember: the owner → owner_required, an admin is removed and audited", async () => {
    const org = await organizations.create(t.db, by(), { name: "Removal" }, owner.userId);
    await organizations.addMember(t.db, org.id, admin.userId);
    await expect(
      organizations.removeMember(serviceDeps(t), by(), org.id, owner.userId),
    ).rejects.toMatchObject({
      code: "owner_required",
    });
    await organizations.removeMember(serviceDeps(t), by(), org.id, admin.userId);
    expect((await memberRows(org.id)).map((m) => m.userId)).toEqual([owner.userId]);
    await expect(
      organizations.removeMember(serviceDeps(t), by(), org.id, admin.userId),
    ).rejects.toMatchObject({
      code: "not_found",
    });
    const [audit] = await t.db
      .select()
      .from(schema.auditLog)
      .where(eq(schema.auditLog.action, "member.remove"));
    expect(audit).toMatchObject({
      organizationId: org.id,
      targetId: admin.userId,
      meta: { role: "admin" },
    });
  });

  it("transferOwnership swaps owner and admin, only to an existing admin", async () => {
    const org = await organizations.create(t.db, by(), { name: "Transfer" }, owner.userId);
    await expect(
      organizations.transferOwnership(t.db, by(), org.id, outsider.userId),
    ).rejects.toMatchObject({ code: "validation" });
    await expect(
      organizations.transferOwnership(t.db, by(), org.id, owner.userId),
    ).rejects.toMatchObject({ code: "validation" });

    await organizations.addMember(t.db, org.id, admin.userId);
    expect(await organizations.transferOwnership(t.db, by(), org.id, admin.userId)).toEqual({
      ownerId: admin.userId,
    });
    const roles = Object.fromEntries((await memberRows(org.id)).map((m) => [m.userId, m.role]));
    expect(roles).toEqual({ [owner.userId]: "admin", [admin.userId]: "owner" });
  });

  it("update changes name and slug, refuses a taken slug, audits changed fields", async () => {
    const org = await organizations.create(t.db, by(), { name: "Rename Me" }, owner.userId);
    const updated = await organizations.update(t.db, by(), org.id, {
      name: "Renamed",
      slug: "renamed",
    });
    expect(updated).toMatchObject({ name: "Renamed", slug: "renamed" });
    await expect(
      organizations.update(t.db, by(), org.id, { slug: "acme-inc" }),
    ).rejects.toMatchObject({
      code: "slug_taken",
    });
    const audits = await t.db
      .select()
      .from(schema.auditLog)
      .where(eq(schema.auditLog.action, "org.update"));
    expect(audits.at(-1)?.meta).toEqual({
      changed: {
        name: { from: "Rename Me", to: "Renamed" },
        slug: { from: "rename-me", to: "renamed" },
      },
    });
  });

  it("remove cascades to members, projects, invites and deletes the API keys", async () => {
    const org = await organizations.create(t.db, by(), { name: "Doomed" }, owner.userId);
    const other = await organizations.create(t.db, by(), { name: "Survivor" }, owner.userId);
    await organizations.addMember(t.db, org.id, admin.userId);
    await insertProject(t.db, org.id);
    await insertInvite(t.db, { organizationId: org.id, email: "x@x.test" });
    const deps = { db: t.db, auth: t.auth, plans: createPlans(t.config) };
    await apiKeys.create(deps, by(), org.id, { name: "doomed key" });
    await apiKeys.create(deps, by(), other.id, { name: "kept key" });

    await organizations.remove(t.db, by(), org.id);

    expect(
      await t.db.select().from(schema.organization).where(eq(schema.organization.id, org.id)),
    ).toEqual([]);
    expect(await memberRows(org.id)).toEqual([]);
    expect(
      await t.db.select().from(schema.project).where(eq(schema.project.organizationId, org.id)),
    ).toEqual([]);
    expect(
      await t.db.select().from(schema.invite).where(eq(schema.invite.organizationId, org.id)),
    ).toEqual([]);
    expect(await apiKeys.list(t.db, org.id)).toEqual([]);
    expect((await apiKeys.list(t.db, other.id)).map((k) => k.name)).toEqual(["kept key"]);
    const audit = await t.db
      .select()
      .from(schema.auditLog)
      .where(eq(schema.auditLog.organizationId, org.id));
    expect(audit).toMatchObject([
      { action: "org.delete", actorId: null, actorLabel: "system", ip: null, targetId: null },
    ]);
    expect(audit[0]?.meta).toEqual({});
    expect(
      await t.db.select().from(schema.auditLog).where(eq(schema.auditLog.organizationId, other.id)),
    ).toHaveLength(2);
  });

  it("listAll counts members and projects", async () => {
    const org = await organizations.create(t.db, by(), { name: "Counted" }, owner.userId);
    await organizations.addMember(t.db, org.id, admin.userId);
    await insertProject(t.db, org.id);
    const row = (await organizations.listAll(t.db)).find((o) => o.id === org.id);
    expect(row).toMatchObject({ memberCount: 2, projectCount: 1 });
  });
});
