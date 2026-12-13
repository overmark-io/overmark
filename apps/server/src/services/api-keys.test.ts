import { schema } from "@overmark/db";
import { ApiError, apiErrorSchema } from "@overmark/shared";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { resolveActor } from "../auth/actor";
import { createPlans, type Plans } from "../plans";
import { createTestApp, type SignedIn, type TestApp } from "../test/harness";
import { insertProject, userCaller } from "../test/helpers";
import { databaseReachable } from "../test-db";
import * as apiKeys from "./api-keys";
import * as organizations from "./organizations";

const reachable = await databaseReachable();

describe.skipIf(!reachable)("API keys", () => {
  let t: TestApp;
  let owner: SignedIn;
  let admin: SignedIn;
  let orgId: string;
  let otherOrgId: string;
  let projectId: string;
  let foreignProjectId: string;
  let deps: { db: TestApp["db"]; auth: TestApp["auth"]; plans: Plans };

  beforeAll(async () => {
    t = await createTestApp({ openSignup: true });
    owner = await t.user("owner@x.test");
    admin = await t.user("admin@x.test");
    orgId = (
      await organizations.create(t.db, userCaller(owner.userId), { name: "Acme" }, owner.userId)
    ).id;
    otherOrgId = (
      await organizations.create(t.db, userCaller(owner.userId), { name: "Other" }, owner.userId)
    ).id;
    await organizations.addMember(t.db, orgId, admin.userId);
    projectId = await insertProject(t.db, orgId);
    foreignProjectId = await insertProject(t.db, otherOrgId);
    deps = { db: t.db, auth: t.auth, plans: createPlans(t.config) };
  });
  afterAll(() => t?.close());

  // Created by an organization admin: the plugin sees the owner, the audit log the admin.
  const byAdmin = () => userCaller(admin.userId, "admin@x.test");
  const resolve = (headers: Record<string, string>) => resolveActor(t, new Headers(headers));

  it("returns an omk_ key once and stores only its hash", async () => {
    const { apiKey, key } = await apiKeys.create(deps, byAdmin(), orgId, { name: "CI" });
    expect(key).toMatch(/^omk_[A-Za-z]{64}$/);
    expect(apiKey).toMatchObject({
      name: "CI",
      projectIds: null,
      readOnly: false,
      createdBy: admin.userId,
      expiresAt: null,
    });
    expect(apiKey.start).toBe(key.slice(0, 6));
    const [row] = await t.db.select().from(schema.apikey).where(eq(schema.apikey.id, apiKey.id));
    expect(row?.referenceId).toBe(orgId);
    expect(row?.key).not.toContain(key.slice(4));
    expect(JSON.stringify(row)).not.toContain(key);
    const [audit] = await t.db
      .select()
      .from(schema.auditLog)
      .where(eq(schema.auditLog.targetId, apiKey.id));
    expect(audit).toMatchObject({
      action: "apikey.create",
      actorId: admin.userId,
      organizationId: orgId,
    });
    expect(JSON.stringify(audit)).not.toContain(key);
  });

  it("resolveActor gives an api_key actor with organization, projectIds and readOnly", async () => {
    const { apiKey, key } = await apiKeys.create(deps, byAdmin(), orgId, {
      name: "Scoped",
      projectIds: [projectId],
      readOnly: true,
    });
    const variants: Record<string, string>[] = [
      { authorization: `Bearer ${key}` },
      { "x-api-key": key },
    ];
    for (const headers of variants) {
      const { actor, authMethod, label } = await resolve(headers);
      expect(authMethod).toBe("api_key");
      expect(label).toBe("Scoped");
      expect(actor).toEqual({
        type: "api_key",
        keyId: apiKey.id,
        organizationId: orgId,
        projectIds: [projectId],
        readOnly: true,
      });
    }
  });

  it("refuses projectIds from another organization and bad input", async () => {
    await expect(
      apiKeys.create(deps, byAdmin(), orgId, { name: "Bad", projectIds: [foreignProjectId] }),
    ).rejects.toMatchObject({ code: "validation" });
    await expect(apiKeys.create(deps, byAdmin(), orgId, { name: "" })).rejects.toMatchObject({
      code: "validation",
    });
    await expect(
      apiKeys.create(deps, byAdmin(), orgId, { name: "Long", expiresInDays: 366 }),
    ).rejects.toMatchObject({ code: "validation" });
  });

  it("a deleted key → invalid_api_key", async () => {
    const { apiKey, key } = await apiKeys.create(deps, byAdmin(), orgId, { name: "Deleted" });
    await apiKeys.remove(t.db, byAdmin(), orgId, apiKey.id);
    await expect(resolve({ "x-api-key": key })).rejects.toMatchObject({ code: "invalid_api_key" });
    await expect(apiKeys.remove(t.db, byAdmin(), orgId, apiKey.id)).rejects.toMatchObject({
      code: "not_found",
    });
  });

  it("cannot delete another organization's key through this one", async () => {
    const { apiKey } = await apiKeys.create(deps, userCaller(owner.userId), otherOrgId, {
      name: "Theirs",
    });
    await expect(apiKeys.remove(t.db, byAdmin(), orgId, apiKey.id)).rejects.toMatchObject({
      code: "not_found",
    });
  });

  it("an expired key → invalid_api_key", async () => {
    const { apiKey, key } = await apiKeys.create(deps, byAdmin(), orgId, {
      name: "Expiring",
      expiresInDays: 1,
    });
    expect(apiKey.expiresAt).not.toBeNull();
    await t.db
      .update(schema.apikey)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(schema.apikey.id, apiKey.id));
    await expect(resolve({ "x-api-key": key })).rejects.toMatchObject({ code: "invalid_api_key" });
  });

  it("garbage → invalid_api_key", async () => {
    await expect(resolve({ authorization: "Bearer omk_garbage" })).rejects.toMatchObject({
      code: "invalid_api_key",
    });
  });

  it("exceeding the per-key limit → 429 rate_limited with Retry-After", async () => {
    const { apiKey, key } = await apiKeys.create(deps, byAdmin(), orgId, { name: "Busy" });
    // Put the key at its limit inside the current window instead of sending 600 requests.
    await t.db
      .update(schema.apikey)
      .set({ requestCount: 600, lastRequest: sql`now()` as unknown as Date })
      .where(eq(schema.apikey.id, apiKey.id));
    await expect(resolve({ "x-api-key": key })).rejects.toMatchObject({
      code: "rate_limited",
      details: { retryAfter: expect.any(Number) },
    });
    const res = await t.request("/api/v1/me", { headers: { "x-api-key": key } });
    expect(res.status).toBe(429);
    expect(Number(res.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(apiErrorSchema.parse(await res.json()).error.code).toBe("rate_limited");
  });

  it("list never contains the key or its hash", async () => {
    const { key } = await apiKeys.create(deps, byAdmin(), orgId, { name: "Listed" });
    const list = await apiKeys.list(t.db, orgId);
    expect(list.map((k) => k.name)).toContain("Listed");
    const text = JSON.stringify(list);
    expect(text).not.toContain(key);
    const hashes = (await t.db.select({ key: schema.apikey.key }).from(schema.apikey)).map(
      (r) => r.key,
    );
    for (const hash of hashes) expect(text).not.toContain(hash);
    for (const item of list) expect(Object.keys(item)).not.toContain("key");
  });

  it("respects the plan limit", async () => {
    const limited: Plans = {
      getLimits: async () => ({
        projects: null,
        members: null,
        apiKeys: 1,
        commentsPerProject: null,
        storageBytes: null,
      }),
      async assertWithin(_db, _org, key, count) {
        if (key === "apiKeys" && count >= 1) throw new ApiError("plan_limit_reached", "limit");
      },
      assertRoom: async () => {},
    };
    await expect(
      apiKeys.create({ ...deps, plans: limited }, byAdmin(), orgId, { name: "Over" }),
    ).rejects.toMatchObject({ code: "plan_limit_reached" });
  });
});
