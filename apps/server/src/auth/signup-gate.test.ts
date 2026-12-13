import { schema } from "@overmark/db";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as instance from "../services/instance";
import * as organizations from "../services/organizations";
import { createTestApp, type TestApp } from "../test/harness";
import { insertInvite, insertProject, userCaller } from "../test/helpers";
import { databaseReachable } from "../test-db";
import { INVITE_HEADER } from "./signup-gate";

const reachable = await databaseReachable();

describe.skipIf(!reachable)("sign-up gate", () => {
  let t: TestApp;
  let orgId: string;
  let projectId: string;
  const day = 86_400_000;

  beforeAll(async () => {
    t = await createTestApp();
    const admin = await t.user("admin@x.test");
    const org = await organizations.create(
      t.db,
      userCaller(admin.userId),
      { name: "Acme" },
      admin.userId,
    );
    orgId = org.id;
    projectId = await insertProject(t.db, orgId);
  });
  afterAll(() => t?.close());

  const userExists = async (email: string) =>
    (await t.db.select().from(schema.user).where(eq(schema.user.email, email))).length > 0;

  it("invite mode (the self-hosted default) refuses a stranger", async () => {
    const res = await t.signUp("stranger@x.test");
    expect(res.status).toBe(403);
    expect(((await res.json()) as { code: string }).code).toBe("SIGNUP_CLOSED");
    expect(await userExists("stranger@x.test")).toBe(false);
  });

  it("a pending email invite for the address allows it", async () => {
    await insertInvite(t.db, { organizationId: orgId, email: "invited@x.test" });
    expect((await t.signUp("Invited@x.test")).status).toBe(200);
    expect(await userExists("invited@x.test")).toBe(true);
  });

  it("a project email invite allows it too", async () => {
    await insertInvite(t.db, { organizationId: orgId, projectId, email: "reporter@x.test" });
    expect((await t.signUp("reporter@x.test")).status).toBe(200);
  });

  it("a valid link invite in the header allows it", async () => {
    const token = await insertInvite(t.db, { organizationId: orgId, projectId });
    const res = await t.signUp("linked@x.test", { headers: { [INVITE_HEADER]: token } });
    expect(res.status).toBe(200);
  });

  it.each([
    ["expired", { expiresAt: new Date(Date.now() - day) }],
    ["revoked", { revokedAt: new Date() }],
    ["used up", { maxUses: 1, uses: 1 }],
  ])("an %s email invite does not", async (label, values) => {
    const email = `email-${label.replace(" ", "-")}@x.test`;
    await insertInvite(t.db, { organizationId: orgId, email, ...values });
    expect((await t.signUp(email)).status).toBe(403);
  });

  it.each([
    ["expired", { expiresAt: new Date(Date.now() - day) }],
    ["revoked", { revokedAt: new Date() }],
    ["used up", { maxUses: 2, uses: 2 }],
  ])("an %s link invite does not", async (label, values) => {
    const token = await insertInvite(t.db, { organizationId: orgId, projectId, ...values });
    const res = await t.signUp(`link-${label.replace(" ", "-")}@x.test`, {
      headers: { [INVITE_HEADER]: token },
    });
    expect(res.status).toBe(403);
  });

  it("an email invite's token in the header does not count as a link invite", async () => {
    const token = await insertInvite(t.db, { organizationId: orgId, email: "someone-else@x.test" });
    expect((await t.signUp("thief@x.test", { headers: { [INVITE_HEADER]: token } })).status).toBe(
      403,
    );
  });

  it("an unknown token does not", async () => {
    const res = await t.signUp("guess@x.test", { headers: { [INVITE_HEADER]: "omi_nope" } });
    expect(res.status).toBe(403);
  });

  it("open mode allows anyone", async () => {
    const adminId = (await instance.getAdminId(t.db)) as string;
    await instance.updateSettings(t.db, userCaller(adminId), t.config, { signup: "open" });
    expect((await t.signUp("anyone@x.test")).status).toBe(200);
    await instance.updateSettings(t.db, userCaller(adminId), t.config, { signup: "invite" });
    expect((await t.signUp("anyone-else@x.test")).status).toBe(403);
  });
});
