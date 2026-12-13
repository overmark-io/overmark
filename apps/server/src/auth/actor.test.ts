import { newId, schema } from "@overmark/db";
import { apiErrorSchema } from "@overmark/shared";
import type { MeResponse } from "@overmark/shared/types";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPlans } from "../plans";
import * as apiKeys from "../services/api-keys";
import * as organizations from "../services/organizations";
import { createTestApp, type SignedIn, type TestApp } from "../test/harness";
import { insertProject, userCaller } from "../test/helpers";
import { databaseReachable } from "../test-db";
import { resolveActor } from "./actor";

const reachable = await databaseReachable();

describe.skipIf(!reachable)("resolveActor and GET /api/v1/me", () => {
  let t: TestApp;
  let admin: SignedIn;
  let member: SignedIn;
  let orgA: string;
  let orgB: string;
  let projectId: string;
  let keyA: string;

  beforeAll(async () => {
    t = await createTestApp({ openSignup: true });
    admin = await t.user("admin@x.test");
    member = await t.user("member@x.test");
    const by = userCaller(member.userId);
    orgA = (await organizations.create(t.db, by, { name: "Org A" }, member.userId)).id;
    orgB = (await organizations.create(t.db, by, { name: "Org B" }, admin.userId)).id;
    await organizations.addMember(t.db, orgB, member.userId);
    projectId = await insertProject(t.db, orgB, "Shop");
    await t.db
      .insert(schema.projectMember)
      .values({ projectId, userId: admin.userId, role: "moderator" });
    keyA = (
      await apiKeys.create({ db: t.db, auth: t.auth, plans: createPlans(t.config) }, by, orgA, {
        name: "A key",
      })
    ).key;
  });
  afterAll(() => t?.close());

  const resolve = (headers: Record<string, string>) => resolveActor(t, new Headers(headers));
  const me = async (headers: Record<string, string>) => {
    const res = await t.request("/api/v1/me", { headers });
    return { status: res.status, body: (await res.json()) as MeResponse };
  };

  it("cookie → user with roles, authMethod cookie", async () => {
    const r = await resolve({ cookie: member.cookie });
    expect(r.authMethod).toBe("cookie");
    expect(r.label).toBe("member@x.test");
    expect(r.actor).toEqual({
      type: "user",
      userId: member.userId,
      isInstanceAdmin: false,
      orgRoles: { [orgA]: "owner", [orgB]: "admin" },
      projectRoles: {},
    });
  });

  it("signed bearer → user, authMethod bearer; the instance admin is flagged", async () => {
    const r = await resolve({ authorization: `Bearer ${admin.bearer}` });
    expect(r.authMethod).toBe("bearer");
    expect(r.actor).toMatchObject({
      type: "user",
      userId: admin.userId,
      isInstanceAdmin: true,
      orgRoles: { [orgB]: "owner" },
      projectRoles: { [projectId]: "moderator" },
    });
  });

  it("an invalid bearer next to a valid cookie authenticates by cookie", async () => {
    const r = await resolve({ cookie: member.cookie, authorization: "Bearer junk.junk" });
    expect(r).toMatchObject({ authMethod: "cookie", actor: { userId: member.userId } });
  });

  it("API key → api_key", async () => {
    const r = await resolve({ authorization: `Bearer ${keyA}` });
    expect(r).toMatchObject({
      authMethod: "api_key",
      actor: { type: "api_key", organizationId: orgA },
    });
  });

  it("nothing → anonymous", async () => {
    expect(await resolve({})).toMatchObject({ authMethod: "none", actor: { type: "anonymous" } });
  });

  it("garbage → anonymous for sessions, errors for keys and guest tokens", async () => {
    expect((await resolve({ cookie: "overmark.session_token=garbage" })).actor.type).toBe(
      "anonymous",
    );
    expect((await resolve({ authorization: "Bearer garbage" })).actor.type).toBe("anonymous");
    expect((await resolve({ authorization: `Bearer ${newId()}.${newId()}` })).actor.type).toBe(
      "anonymous",
    );
    await expect(resolve({ "x-api-key": "garbage" })).rejects.toMatchObject({
      code: "invalid_api_key",
    });
    await expect(resolve({ authorization: "Bearer omg_whatever" })).rejects.toMatchObject({
      code: "unauthenticated",
    });
  });

  it("/me without credentials → 401 unauthenticated", async () => {
    const res = await t.request("/api/v1/me");
    expect(res.status).toBe(401);
    expect(apiErrorSchema.parse(await res.json()).error.code).toBe("unauthenticated");
  });

  it("/me for a user lists every organization and direct project memberships", async () => {
    const { status, body } = await me({ cookie: admin.cookie });
    expect(status).toBe(200);
    expect(body.user).toMatchObject({ id: admin.userId, email: "admin@x.test" });
    expect(body.isInstanceAdmin).toBe(true);
    expect(body.organizations).toEqual([
      { id: orgB, name: "Org B", slug: "org-b", role: "owner", can: expect.any(Object) },
    ]);
    expect(body.projects).toEqual([
      {
        id: projectId,
        organizationId: orgB,
        organizationName: "Org B",
        name: "Shop",
        role: "moderator",
      },
    ]);

    const other = await me({ authorization: `Bearer ${member.bearer}` });
    expect(other.body.isInstanceAdmin).toBe(false);
    // Both memberships can share a millisecond, so their order is not asserted.
    expect(other.body.organizations.map((o) => [o.slug, o.role])).toEqual(
      expect.arrayContaining([
        ["org-a", "owner"],
        ["org-b", "admin"],
      ]),
    );
    expect(other.body.organizations).toHaveLength(2);
  });

  it("/me for an API key shows only its own organization", async () => {
    const { status, body } = await me({ "x-api-key": keyA });
    expect(status).toBe(200);
    expect(body.user).toBeNull();
    expect(body.isInstanceAdmin).toBe(false);
    expect(body.actor).toMatchObject({ type: "api_key", organizationId: orgA });
    expect(body.organizations).toEqual([
      { id: orgA, name: "Org A", slug: "org-a", role: null, can: null },
    ]);
    expect(body.projects).toEqual([]);
  });

  it("/me with a bad API key → 401 invalid_api_key", async () => {
    const res = await t.request("/api/v1/me", { headers: { "x-api-key": "omk_nope" } });
    expect(res.status).toBe(401);
    expect(apiErrorSchema.parse(await res.json()).error.code).toBe("invalid_api_key");
  });
});
