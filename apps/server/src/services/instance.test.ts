import { schema } from "@overmark/db";
import { ApiError } from "@overmark/shared";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { resolveActor } from "../auth/actor";
import { createTestApp, type SignedIn, type TestApp } from "../test/harness";
import { userCaller } from "../test/helpers";
import { databaseReachable } from "../test-db";
import * as instance from "./instance";

const reachable = await databaseReachable();

describe.skipIf(!reachable)("instance admin transfer", () => {
  let t: TestApp;
  let first: SignedIn;
  let second: SignedIn;
  let third: SignedIn;

  beforeAll(async () => {
    t = await createTestApp({ openSignup: true });
    first = await t.user("first@x.test");
    second = await t.user("second@x.test");
    third = await t.user("third@x.test");
  });
  afterAll(() => t?.close());

  const isAdmin = async (s: SignedIn) => {
    const { actor } = await resolveActor(t, new Headers({ cookie: s.cookie }));
    return actor.type === "user" && actor.isInstanceAdmin;
  };

  it("moves the role; the old admin is no longer admin on the next resolveActor", async () => {
    expect(await isAdmin(first)).toBe(true);
    const { admin } = await instance.transferAdmin(t.db, userCaller(first.userId), second.userId, {
      emailEnabled: false,
    });
    expect(admin).toMatchObject({ id: second.userId, email: "second@x.test" });
    expect(await instance.getAdminId(t.db)).toBe(second.userId);
    expect(await isAdmin(first)).toBe(false);
    expect(await isAdmin(second)).toBe(true);
  });

  it("writes an audit row", async () => {
    const rows = await t.db
      .select()
      .from(schema.auditLog)
      .where(eq(schema.auditLog.action, "instance.transfer"));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      actorType: "user",
      actorId: first.userId,
      targetId: second.userId,
      meta: { from: first.userId, to: second.userId, invitesRevoked: 0 },
    });
  });

  it("refuses an unknown target and oneself", async () => {
    const by = userCaller(second.userId);
    await expect(
      instance.transferAdmin(t.db, by, "nope", { emailEnabled: false }),
    ).rejects.toMatchObject({
      code: "validation",
    });
    await expect(
      instance.transferAdmin(t.db, by, second.userId, { emailEnabled: false }),
    ).rejects.toMatchObject({ code: "validation" });
  });

  it("refuses an unverified target when email is on", async () => {
    await expect(
      instance.transferAdmin(t.db, userCaller(second.userId), third.userId, { emailEnabled: true }),
    ).rejects.toMatchObject({ code: "validation" });
  });

  it("refuses a caller who is not the admin with conflict", async () => {
    await expect(
      instance.transferAdmin(t.db, userCaller(first.userId), third.userId, { emailEnabled: false }),
    ).rejects.toMatchObject({ code: "conflict" });
  });

  it("two concurrent transfers from the same admin: one succeeds, one conflicts", async () => {
    const by = userCaller(second.userId);
    const results = await Promise.allSettled([
      instance.transferAdmin(t.db, by, first.userId, { emailEnabled: false }),
      instance.transferAdmin(t.db, by, third.userId, { emailEnabled: false }),
    ]);
    const ok = results.filter((r) => r.status === "fulfilled");
    const failed = results.filter((r) => r.status === "rejected");
    expect(ok).toHaveLength(1);
    expect(failed).toHaveLength(1);
    expect((failed[0] as PromiseRejectedResult).reason).toBeInstanceOf(ApiError);
    expect(((failed[0] as PromiseRejectedResult).reason as ApiError).code).toBe("conflict");
    const rows = await t.db
      .select()
      .from(schema.instanceSetting)
      .where(eq(schema.instanceSetting.key, "instance_admin"));
    expect(rows).toHaveLength(1);
  });

  it("offers no way to add, remove or share the admin", () => {
    expect(Object.keys(instance).sort()).toEqual(
      [
        "claimAdmin",
        "defaultSettings",
        "getAdminId",
        "getSettings",
        "noAdminWarning",
        "transferAdmin",
        "unverifiedAdminWarning",
        "updateSettings",
      ].sort(),
    );
  });
});

describe.skipIf(!reachable)("instance settings", () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(() => t?.close());

  it("defaults to invite / instance_admin self-hosted and open / anyone on the cloud", async () => {
    expect(await instance.getSettings(t.db, { cloud: false })).toEqual({
      signup: "invite",
      orgCreation: "instance_admin",
    });
    expect(await instance.getSettings(t.db, { cloud: true })).toEqual({
      signup: "open",
      orgCreation: "anyone",
    });
  });

  it("updates one field, keeps the other, and audits the change", async () => {
    const admin = await t.user("settings-admin@x.test");
    const by = userCaller(admin.userId);
    await expect(
      instance.updateSettings(t.db, userCaller("not-the-admin"), t.config, { signup: "open" }),
    ).rejects.toMatchObject({ code: "forbidden" });
    const after = await instance.updateSettings(t.db, by, t.config, { orgCreation: "anyone" });
    expect(after).toEqual({ signup: "invite", orgCreation: "anyone" });
    expect(await instance.getSettings(t.db, t.config)).toEqual(after);
    const rows = await t.db
      .select()
      .from(schema.auditLog)
      .where(and(eq(schema.auditLog.action, "instance.settings.update")));
    expect(rows[0]?.meta).toEqual({
      changed: { orgCreation: { from: "instance_admin", to: "anyone" } },
    });
  });
});
