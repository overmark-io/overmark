import { schema } from "@overmark/db";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPlans } from "../plans";
import { createTestApp, type TestApp } from "../test/harness";
import { userCaller } from "../test/helpers";
import { databaseReachable } from "../test-db";
import * as apiKeys from "./api-keys";
import { type Caller, list, record } from "./audit";
import * as instance from "./instance";
import * as organizations from "./organizations";

const reachable = await databaseReachable();

const AUDIT_COLUMNS = [
  "action",
  "actorId",
  "actorLabel",
  "actorType",
  "createdAt",
  "id",
  "ip",
  "meta",
  "organizationId",
  "projectId",
  "targetId",
  "targetType",
  "via",
].sort();

describe.skipIf(!reachable)("audit log", () => {
  let t: TestApp;
  let orgId: string;
  const secrets: string[] = [];

  beforeAll(async () => {
    t = await createTestApp({ openSignup: true });
    const owner = await t.user("owner@x.test");
    const other = await t.user("other@x.test");
    const by = userCaller(owner.userId, "owner@x.test");
    orgId = (await organizations.create(t.db, by, { name: "Audited" }, owner.userId)).id;
    await organizations.update(t.db, by, orgId, { name: "Audited 2" });
    await organizations.addMember(t.db, orgId, other.userId);
    await organizations.transferOwnership(t.db, by, orgId, other.userId);
    const deps = { db: t.db, auth: t.auth, plans: createPlans(t.config) };
    const created = await apiKeys.create(deps, by, orgId, { name: "k" });
    secrets.push(created.key, owner.bearer, owner.cookie, other.bearer);
    await apiKeys.remove(t.db, by, orgId, created.apiKey.id);
    await instance.transferAdmin(t.db, by, other.userId, { emailEnabled: false });
  });
  afterAll(() => t?.close());

  it("every row has the shape of design §3.6 and no secret anywhere", async () => {
    const rows = await t.db.select().from(schema.auditLog);
    expect(rows.map((r) => r.action).sort()).toEqual(
      [
        "apikey.create",
        "apikey.delete",
        "instance.claim",
        "instance.transfer",
        "org.create",
        "org.transfer",
        "org.update",
      ].sort(),
    );
    for (const row of rows) {
      expect(Object.keys(row).sort()).toEqual(AUDIT_COLUMNS);
      expect(["user", "api_key", "guest", "system"]).toContain(row.actorType);
      expect(["instance", "organization", "project", "api_key", "guest", "system"]).toContain(
        row.via,
      );
      expect(row.actorLabel.length).toBeGreaterThan(0);
      expect(row.createdAt).toBeInstanceOf(Date);
      const text = JSON.stringify(row);
      for (const secret of secrets) {
        const token = secret.replace(/^overmark\.session_token=/, "").split(".")[0] ?? secret;
        expect(text).not.toContain(token);
      }
      expect(text).not.toMatch(/password|omk_[A-Za-z]{20,}/i);
    }
    const user = rows.find((r) => r.action === "org.update");
    expect(user).toMatchObject({
      actorType: "user",
      actorLabel: "owner@x.test",
      ip: "203.0.113.7",
      organizationId: orgId,
    });
  });

  it("list pages newest first and filters by organization or instance", async () => {
    const page1 = await list(t.db, { organizationId: orgId }, { limit: 2 });
    expect(page1.items).toHaveLength(2);
    expect(page1.nextCursor).not.toBeNull();
    const page2 = await list(
      t.db,
      { organizationId: orgId },
      { limit: 50, cursor: page1.nextCursor },
    );
    const all = [...page1.items, ...page2.items];
    expect(all.map((e) => e.action)).toEqual([
      "apikey.delete",
      "apikey.create",
      "org.transfer",
      "org.update",
      "org.create",
    ]);
    expect(page2.nextCursor).toBeNull();
    expect(new Set(all.map((e) => e.id)).size).toBe(all.length);

    const inst = await list(t.db, { instance: true });
    expect(inst.items.map((e) => e.action).sort()).toEqual(["instance.claim", "instance.transfer"]);
  });

  it("includes instance-admin actions in the organization's log", async () => {
    const staff: Caller = {
      billing: false,
      type: "user",
      id: "staff",
      label: "staff@x.test",
      via: "instance",
      ip: null,
    };
    await record(t.db, staff, {
      action: "org.update",
      organizationId: orgId,
      meta: { changed: {} },
    });
    const org = await list(t.db, { organizationId: orgId }, { limit: 1 });
    expect(org.items[0]).toMatchObject({ via: "instance", actorLabel: "staff@x.test" });
    const inst = await list(t.db, { instance: true }, { limit: 1 });
    expect(inst.items[0]).toMatchObject({ via: "instance", organizationId: orgId });
  });

  it("pages through rows that share one created_at without skipping or repeating any (M1)", async () => {
    const org = (
      await organizations.create(
        t.db,
        userCaller("same"),
        { name: "Same ms" },
        (
          await t.signIn("owner@x.test")
        ).userId,
      )
    ).id;
    // Microsecond timestamps inside one millisecond, and a run with the very same value.
    const stamps = [
      "2026-11-15 10:00:00.123001+00",
      "2026-11-15 10:00:00.123002+00",
      "2026-11-15 10:00:00.123900+00",
      "2026-11-15 10:00:00.123900+00",
      "2026-11-15 10:00:00.123900+00",
      "2026-11-15 10:00:00.123900+00",
      "2026-11-15 10:00:00.123999+00",
    ];
    for (const [i, at] of stamps.entries()) {
      await t.db.insert(schema.auditLog).values({
        id: `same-${i}`,
        createdAt: sql`${at}::timestamptz` as unknown as Date,
        actorType: "system",
        actorLabel: "system",
        via: "system",
        organizationId: org,
        action: `test.${i}`,
      });
    }
    const expected = (await list(t.db, { organizationId: org }, { limit: 100 })).items.map(
      (e) => e.id,
    );
    expect(expected).toHaveLength(stamps.length + 1); // + org.create
    for (const limit of [1, 2, 3]) {
      const seen: string[] = [];
      let cursor: string | null = null;
      do {
        const page: Awaited<ReturnType<typeof list>> = await list(
          t.db,
          { organizationId: org },
          { limit, cursor },
        );
        seen.push(...page.items.map((e) => e.id));
        cursor = page.nextCursor;
      } while (cursor);
      expect(seen).toEqual(expected);
    }
  });

  it("N11: a cursor with an impossible date, year 0000 or a bad id is 400, not 500", async () => {
    for (const raw of [
      "2026-99-99T99:99:99.999999Z|x",
      "0000-01-01T00:00:00.000000Z|x",
      "2026-02-30T10:00:00.000000Z|x",
      "2026-11-15T10:00:00.123456Z|a\u0000b",
      "2026-11-15T10:00:00.123456Z|x|y",
    ]) {
      const cursor = Buffer.from(raw).toString("base64url");
      await expect(list(t.db, { organizationId: orgId }, { cursor })).rejects.toMatchObject({
        code: "validation",
      });
    }
    // A well-formed cursor still pages.
    const ok = Buffer.from("2026-11-15T10:00:00.123456Z|abc").toString("base64url");
    await expect(list(t.db, { organizationId: orgId }, { cursor: ok })).resolves.toBeTruthy();
  });

  it("refuses a cursor that is not one it issued", async () => {
    const bad = Buffer.from("2026-11-15T10:00:00.123Z|x").toString("base64url");
    await expect(list(t.db, { organizationId: orgId }, { cursor: bad })).rejects.toMatchObject({
      code: "validation",
    });
  });
});
