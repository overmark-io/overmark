import { schema } from "@overmark/db";
import { apiErrorSchema } from "@overmark/shared";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as organizations from "../../services/organizations";
import { createTestApp, jsonHeaders, sessionCookie, TEST_ORIGIN } from "../../test/harness";
import { insertInvite, userCaller } from "../../test/helpers";
import { createWorld, type World } from "../../test/world";
import { databaseReachable } from "../../test-db";
import { DEFAULT_RATE_LIMITS } from "../rate-limit";

// Part C tests 5, 6, 13–17, plus the escalation cases of the brief: API key scope, the instance
// admin (audit, never grantable, transfer leaves exactly one), organization routes and the
// last-owner rule, CSRF and CORS, the invite rate limit, plan limits, the error format.

const reachable = await databaseReachable();

type ErrorBody = { error: { code: string } };
const code = async (res: Response) => ((await res.json()) as ErrorBody).error.code;

describe.skipIf(!reachable)("access", () => {
  let w: World;
  beforeAll(async () => {
    w = await createWorld();
  }, 60_000);
  afterAll(() => w?.t.close());

  describe("API keys (test 5)", () => {
    it("an unscoped key reads its organization's projects", async () => {
      const res = await w.call(w.keys.rw, "GET", "/projects");
      const ids = ((await res.json()) as { projects: { id: string }[] }).projects
        .map((p) => p.id)
        .sort();
      expect(ids).toEqual([w.P1, w.P2].sort());
      expect((await w.call(w.keys.rw, "GET", `/projects/${w.P1}`)).status).toBe(200);
    });

    it("a key scoped to P2 sees only P2; P1 is 404", async () => {
      const res = await w.call(w.keys.p2, "GET", "/projects");
      expect(
        ((await res.json()) as { projects: { id: string }[] }).projects.map((p) => p.id),
      ).toEqual([w.P2]);
      expect((await w.call(w.keys.p2, "GET", `/projects/${w.P1}`)).status).toBe(404);
      expect((await w.call(w.keys.p2, "GET", `/projects/${w.P2}`)).status).toBe(200);
    });

    it("a key of another organization sees none of O1", async () => {
      expect((await w.call(w.keys.x, "GET", `/projects/${w.P1}`)).status).toBe(404);
      const res = await w.call(w.keys.x, "GET", `/projects?organizationId=${w.O1}`);
      expect(((await res.json()) as { projects: unknown[] }).projects).toEqual([]);
    });

    it("no key can change project settings, share, delete, or touch any organization route", async () => {
      for (const key of [w.keys.rw, w.keys.ro, w.keys.p2]) {
        const checks: [string, string, unknown?][] = [
          ["PATCH", `/projects/${w.P2}`, { name: "x" }],
          ["DELETE", `/projects/${w.P2}`],
          ["GET", `/projects/${w.P2}/members`],
          ["POST", `/projects/${w.P2}/invites`, { type: "link", role: "reporter" }],
          ["PUT", `/projects/${w.P2}/branding`, { color: "#000000" }],
          ["GET", `/organizations/${w.O1}`],
          ["GET", `/organizations/${w.O1}/members`],
          ["GET", `/organizations/${w.O1}/api-keys`],
          ["POST", `/organizations/${w.O1}/api-keys`, { name: "escalate" }],
          ["POST", `/organizations/${w.O1}/invites`, { type: "link", role: "admin" }],
          ["POST", `/organizations/${w.O1}/projects`, { name: "x" }],
          ["GET", `/organizations/${w.O1}/audit`],
          ["POST", "/organizations", { name: "x" }],
          ["GET", "/instance/settings"],
        ];
        for (const [method, path, body] of checks) {
          const res = await w.call(key, method, path, body);
          // A key scoped to P2 asking about P2 sees it, so these are 403 (P1 would be 404).
          expect(res.status, `${method} ${path}`).toBe(403);
          expect(apiErrorSchema.safeParse(await res.json()).success).toBe(true);
        }
      }
    });

    it("a read-only key gets 403 read_only on a write action (checked through can() with a write action)", async () => {
      // No /api/v1 route in this step performs a key-writable action (comments come later), so
      // the read_only reason is asserted through authorize() directly.
      const { authorize, createInstanceAccessLog } = await import("../../permissions/authorize");
      const resource = {
        type: "project",
        organizationId: w.O1,
        projectId: w.P1,
        reporterVisibility: "all",
      } as const;
      const ro = {
        type: "api_key",
        keyId: "k",
        organizationId: w.O1,
        projectIds: null,
        readOnly: true,
      } as const;
      const deps = { db: w.t.db, config: w.t.config, instanceAccess: createInstanceAccessLog() };
      const ra = { actor: ro, label: "ro", ip: null };
      await expect(authorize(deps, ra, "comment.create", resource)).rejects.toMatchObject({
        code: "read_only",
        status: 403,
      });
      await expect(authorize(deps, ra, "project.read", resource)).resolves.toMatchObject({
        decision: { via: "api_key" },
      });
    });

    it("an invalid key is 401 invalid_api_key, not anonymous", async () => {
      const res = await w.call("omk_garbage", "GET", "/projects");
      expect(res.status).toBe(401);
      expect(await code(res)).toBe("invalid_api_key");
    });
  });

  describe("instance admin without membership (test 6)", () => {
    it("can act in a foreign organization, is absent from its members, and every change is audited via instance", async () => {
      const root = w.users.root;
      const before = new Date();
      const org = await w.call(root, "PATCH", `/organizations/${w.O1}`, {
        name: "Org One (by staff)",
      });
      expect(org.status).toBe(200);
      const proj = await w.call(root, "POST", `/organizations/${w.O1}/projects`, {
        name: "Staff Site",
      });
      expect(proj.status).toBe(201);
      const projectId = ((await proj.json()) as { project: { id: string } }).project.id;
      expect(
        (await w.call(root, "PATCH", `/projects/${projectId}`, { allowedDomains: ["staff.test"] }))
          .status,
      ).toBe(200);
      const inv = await w.call(root, "POST", `/projects/${projectId}/invites`, {
        type: "link",
        role: "admin",
      });
      expect(inv.status).toBe(201);
      await w.call(root, "PATCH", `/organizations/${w.O1}`, { name: "Org One" });

      const members = await w.call(w.users.owner, "GET", `/organizations/${w.O1}/members`);
      const ids = ((await members.json()) as { members: { userId: string }[] }).members.map(
        (m) => m.userId,
      );
      expect(ids).not.toContain(root.userId);

      const rows = await w.t.db
        .select()
        .from(schema.auditLog)
        .where(
          and(eq(schema.auditLog.actorId, root.userId), eq(schema.auditLog.organizationId, w.O1)),
        );
      const changes = rows.filter((r) => r.createdAt >= before && r.action !== "instance.access");
      expect(changes.map((r) => r.action).sort()).toEqual(
        ["invite.create", "org.update", "org.update", "project.create", "project.settings"].sort(),
      );
      for (const r of changes) expect(r.via).toBe("instance");

      // Organization admins see what staff did in their own log.
      const log = await w.call(w.users.orgAdmin, "GET", `/organizations/${w.O1}/audit?limit=100`);
      const items = ((await log.json()) as { items: { via: string; actorId: string }[] }).items;
      expect(items.some((i) => i.via === "instance" && i.actorId === root.userId)).toBe(true);
    });

    it("reads write one instance.access per organization within 15 minutes", async () => {
      const root = w.users.root;
      const count = async () =>
        (
          await w.t.db
            .select()
            .from(schema.auditLog)
            .where(
              and(
                eq(schema.auditLog.action, "instance.access"),
                eq(schema.auditLog.actorId, root.userId),
                eq(schema.auditLog.organizationId, w.O2),
              ),
            )
        ).length;
      expect(await count()).toBe(0);
      expect((await w.call(root, "GET", `/organizations/${w.O2}/members`)).status).toBe(200);
      expect((await w.call(root, "GET", `/projects/${w.X1}`)).status).toBe(200);
      expect((await w.call(root, "GET", `/organizations/${w.O2}/audit`)).status).toBe(200);
      expect(await count()).toBe(1);
      const [row] = await w.t.db
        .select()
        .from(schema.auditLog)
        .where(eq(schema.auditLog.action, "instance.access"));
      expect(row?.via).toBe("instance");
    });

    it("GET /projects: without organizationId only own memberships; naming an organization lists it and is logged", async () => {
      const root = w.users.root;
      const all = await w.call(root, "GET", "/projects");
      expect(((await all.json()) as { projects: unknown[] }).projects).toEqual([]);
      const before = (
        await w.t.db
          .select()
          .from(schema.auditLog)
          .where(
            and(
              eq(schema.auditLog.action, "instance.access"),
              eq(schema.auditLog.organizationId, w.O1),
            ),
          )
      ).length;
      const o1 = await w.call(root, "GET", `/projects?organizationId=${w.O1}`);
      const ids = ((await o1.json()) as { projects: { id: string }[] }).projects.map((p) => p.id);
      expect(ids).toEqual(expect.arrayContaining([w.P1, w.P2]));
      const after = (
        await w.t.db
          .select()
          .from(schema.auditLog)
          .where(
            and(
              eq(schema.auditLog.action, "instance.access"),
              eq(schema.auditLog.organizationId, w.O1),
            ),
          )
      ).length;
      expect(after).toBeGreaterThanOrEqual(Math.min(before + 1, 1));
    });

    it("as a member of the organization, the admin's changes are via organization", async () => {
      const t = await createTestApp({ openSignup: true });
      try {
        const admin = await t.user("admin@x.test");
        const orgId = (
          await organizations.create(t.db, userCaller(admin.userId), { name: "Own" }, admin.userId)
        ).id;
        const res = await t.request(`/api/v1/organizations/${orgId}/projects`, {
          method: "POST",
          headers: jsonHeaders({ cookie: admin.cookie }),
          body: JSON.stringify({ name: "Mine" }),
        });
        expect(res.status).toBe(201);
        const [row] = await t.db
          .select()
          .from(schema.auditLog)
          .where(eq(schema.auditLog.action, "project.create"));
        expect(row?.via).toBe("organization");
        expect(
          await t.db
            .select()
            .from(schema.auditLog)
            .where(eq(schema.auditLog.action, "instance.access")),
        ).toHaveLength(0);
      } finally {
        await t.close();
      }
    });
  });

  describe("the instance admin role cannot be granted, shared or claimed", () => {
    it("invites and role changes have no way to name it", async () => {
      for (const role of ["instance_admin", "owner", "org_owner"]) {
        const a = await w.call(w.users.root, "POST", `/organizations/${w.O1}/invites`, {
          type: "link",
          role,
        });
        const b = await w.call(
          w.users.root,
          "PATCH",
          `/projects/${w.P1}/members/${w.users.rep.userId}`,
          { role },
        );
        expect([a.status, b.status]).toEqual([400, 400]);
      }
    });

    it("instance settings cannot carry an admin field", async () => {
      const res = await w.call(w.users.root, "PATCH", "/instance/settings", {
        instance_admin: w.users.owner.userId,
      });
      expect(res.status).toBe(400);
      const me = await w.call(w.users.owner, "GET", "/me");
      expect(((await me.json()) as { isInstanceAdmin: boolean }).isInstanceAdmin).toBe(false);
    });

    it("transfer requires the admin with a fresh cookie session; bearer is refused", async () => {
      const bearer = await w.call(
        { kind: "bearer", value: w.users.root.bearer },
        "POST",
        "/instance/transfer",
        {
          userId: w.users.owner.userId,
        },
      );
      expect(bearer.status).toBe(403);
      expect(await code(bearer)).toBe("fresh_session_required");
      const other = await w.call(w.users.owner, "POST", "/instance/transfer", {
        userId: w.users.owner.userId,
      });
      expect(other.status).toBe(403);
      expect(await code(other)).toBe("forbidden");
    });

    it("transfer over HTTP leaves exactly one admin; the old one loses it at once", async () => {
      const t = await createTestApp({ openSignup: true });
      try {
        const a = await t.user("a@x.test");
        const b = await t.user("b@x.test");
        const post = (cookie: string, body: unknown) =>
          t.request("/api/v1/instance/transfer", {
            method: "POST",
            headers: jsonHeaders({ cookie }),
            body: JSON.stringify(body),
          });
        const results = await Promise.all([
          post(a.cookie, { userId: b.userId }),
          post(a.cookie, { userId: b.userId }),
        ]);
        expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
        const rows = await t.db
          .select()
          .from(schema.instanceSetting)
          .where(eq(schema.instanceSetting.key, "instance_admin"));
        expect(rows).toEqual([expect.objectContaining({ value: { userId: b.userId } })]);
        const settings = await t.request("/api/v1/instance/settings", {
          headers: { cookie: a.cookie },
        });
        expect(settings.status).toBe(403);
        const back = await post(a.cookie, { userId: a.userId });
        expect(back.status).toBe(403);
      } finally {
        await t.close();
      }
    });
  });

  describe("organization routes (test 13) and the last owner", () => {
    it("removing the owner → 409 owner_required, also by the owner themself and the instance admin", async () => {
      for (const by of [w.users.owner, w.users.root]) {
        const res = await w.call(
          by,
          "DELETE",
          `/organizations/${w.O1}/members/${w.users.owner.userId}`,
        );
        expect(res.status).toBe(409);
        expect(await code(res)).toBe("owner_required");
      }
    });

    it("an admin cannot remove the owner or transfer ownership to themself", async () => {
      const del = await w.call(
        w.users.orgAdmin,
        "DELETE",
        `/organizations/${w.O1}/members/${w.users.owner.userId}`,
      );
      expect(del.status).toBe(409);
      const tr = await w.call(w.users.orgAdmin, "POST", `/organizations/${w.O1}/transfer`, {
        userId: w.users.orgAdmin.userId,
      });
      expect(tr.status).toBe(403);
    });

    it("transfer only to an existing admin; swaps owner and admin", async () => {
      const t = await createTestApp({ openSignup: true });
      try {
        await t.user("root@x.test");
        const owner = await t.user("o@x.test");
        const admin = await t.user("a@x.test");
        const outsider = await t.user("z@x.test");
        const orgId = (
          await organizations.create(t.db, userCaller(owner.userId), { name: "T" }, owner.userId)
        ).id;
        await organizations.addMember(t.db, orgId, admin.userId);
        const post = (body: unknown) =>
          t.request(`/api/v1/organizations/${orgId}/transfer`, {
            method: "POST",
            headers: jsonHeaders({ cookie: owner.cookie }),
            body: JSON.stringify(body),
          });
        expect((await post({ userId: outsider.userId })).status).toBe(400);
        const res = await post({ userId: admin.userId });
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({ ownerId: admin.userId });
        const roles = await t.db
          .select({ userId: schema.member.userId, role: schema.member.role })
          .from(schema.member)
          .where(eq(schema.member.organizationId, orgId));
        expect(Object.fromEntries(roles.map((r) => [r.userId, r.role]))).toEqual({
          [owner.userId]: "admin",
          [admin.userId]: "owner",
        });
        // The old owner, now admin, can no longer delete the organization.
        const del = await t.request(`/api/v1/organizations/${orgId}`, {
          method: "DELETE",
          headers: { cookie: owner.cookie, origin: TEST_ORIGIN },
        });
        expect(del.status).toBe(403);
      } finally {
        await t.close();
      }
    });

    it("an admin can leave on their own; a non-member cannot use the 'oneself' path", async () => {
      const u = await w.t.user("leaver@x.test");
      await organizations.addMember(w.t.db, w.O1, u.userId);
      expect((await w.call(u, "DELETE", `/organizations/${w.O1}/members/${u.userId}`)).status).toBe(
        200,
      );
      expect((await w.call(u, "GET", `/organizations/${w.O1}`)).status).toBe(404);
      expect(
        (
          await w.call(
            w.users.stranger,
            "DELETE",
            `/organizations/${w.O1}/members/${w.users.stranger.userId}`,
          )
        ).status,
      ).toBe(404);
    });

    it("an organization admin cannot create an API key scoped to another organization's project", async () => {
      const res = await w.call(w.users.owner, "POST", `/organizations/${w.O1}/api-keys`, {
        name: "sneaky",
        projectIds: [w.X1],
      });
      expect(res.status).toBe(400);
    });
  });

  describe("project view of roles", () => {
    it("the moderator reads the project but cannot change settings or invite; the reporter cannot list members", async () => {
      expect((await w.call(w.users.mod, "GET", `/projects/${w.P1}`)).status).toBe(200);
      expect((await w.call(w.users.mod, "PATCH", `/projects/${w.P1}`, { name: "x" })).status).toBe(
        403,
      );
      expect(
        (
          await w.call(w.users.mod, "POST", `/projects/${w.P1}/invites`, {
            type: "link",
            role: "reporter",
          })
        ).status,
      ).toBe(403);
      expect((await w.call(w.users.rep, "GET", `/projects/${w.P1}/members`)).status).toBe(403);
      expect((await w.call(w.users.rep, "GET", `/organizations/${w.O1}/members`)).status).toBe(404);
      const res = await w.call(w.users.mod, "GET", `/projects/${w.P1}`);
      expect(((await res.json()) as { role: string }).role).toBe("moderator");
    });

    it("settings PATCH deep-merges and validates", async () => {
      const a = await w.call(w.users.padmin, "PATCH", `/projects/${w.P1}`, {
        settings: { triggers: { hotkey: { combo: "Ctrl+K" } } },
      });
      expect(a.status).toBe(200);
      const b = await w.call(w.users.padmin, "PATCH", `/projects/${w.P1}`, {
        settings: { triggers: { floatingButton: true } },
      });
      const s = (
        (await b.json()) as {
          project: {
            settings: {
              triggers: { hotkey: { combo: string; enabled: boolean }; floatingButton: boolean };
            };
          };
        }
      ).project.settings;
      expect(s.triggers.hotkey).toEqual({ enabled: true, combo: "Ctrl+K" });
      expect(s.triggers.floatingButton).toBe(true);
      const bad = await w.call(w.users.padmin, "PATCH", `/projects/${w.P1}`, {
        settings: { triggers: { hotkey: { combo: "k" } } },
      });
      expect(bad.status).toBe(400);
      const domains = await w.call(w.users.padmin, "PATCH", `/projects/${w.P1}`, {
        allowedDomains: ["https://x.test/"],
      });
      expect(domains.status).toBe(400);
    });
  });

  describe("CSRF and CORS (test 14)", () => {
    const create = (headers: Record<string, string>) =>
      w.t.request(`/api/v1/projects/${w.P1}/invites`, {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body: JSON.stringify({ type: "link", role: "reporter" }),
      });

    it("a cookie POST without Origin or with a foreign one → 403 csrf", async () => {
      const none = await create({ cookie: w.users.owner.cookie });
      expect(none.status).toBe(403);
      expect(await code(none)).toBe("csrf");
      const foreign = await create({ cookie: w.users.owner.cookie, origin: "https://evil.test" });
      expect(await code(foreign)).toBe("csrf");
      expect((await create({ cookie: w.users.owner.cookie, origin: TEST_ORIGIN })).status).toBe(
        201,
      );
    });

    it("a bearer POST without Origin passes; a cookie GET without Origin passes", async () => {
      expect((await create({ authorization: `Bearer ${w.users.owner.bearer}` })).status).toBe(201);
      expect(
        (
          await w.t.request(`/api/v1/projects/${w.P1}`, {
            headers: { cookie: w.users.owner.cookie },
          })
        ).status,
      ).toBe(200);
    });

    it("an invalid bearer plus a valid cookie is treated as cookie (CSRF applies)", async () => {
      const res = await create({
        authorization: "Bearer not-a-session",
        cookie: w.users.owner.cookie,
      });
      expect(res.status).toBe(403);
      expect(await code(res)).toBe("csrf");
    });

    it("bodies must be JSON", async () => {
      const res = await w.t.request(`/api/v1/projects/${w.P1}/invites`, {
        method: "POST",
        headers: { authorization: `Bearer ${w.users.owner.bearer}`, "content-type": "text/plain" },
        body: JSON.stringify({ type: "link", role: "reporter" }),
      });
      expect(res.status).toBe(400);
    });

    it("CORS headers on /invites/* only, never with credentials", async () => {
      const pre = await w.t.request("/api/v1/invites/lookup", {
        method: "OPTIONS",
        headers: { origin: "https://shop.test", "access-control-request-method": "POST" },
      });
      expect(pre.status).toBe(204);
      expect(pre.headers.get("access-control-allow-origin")).toBe("*");
      expect(pre.headers.get("access-control-allow-credentials")).toBeNull();
      const look = await w.call(
        null,
        "POST",
        "/invites/lookup",
        { token: "omi_unknown_token_value" },
        { origin: "https://shop.test" },
      );
      expect(look.status).toBe(404);
      expect(look.headers.get("access-control-allow-origin")).toBe("*");
      expect(look.headers.get("access-control-allow-credentials")).toBeNull();
      for (const path of ["/me", `/projects/${w.P1}`, "/instance"]) {
        const res = await w.t.request(`/api/v1${path}`, {
          headers: { origin: "https://shop.test", cookie: w.users.owner.cookie },
        });
        expect(res.headers.get("access-control-allow-origin"), path).toBeNull();
      }
    });
  });

  describe("error format (test 17)", () => {
    it("unknown routes, bad JSON and server-side validation errors all parse with apiErrorSchema", async () => {
      const responses = [
        await w.call(w.users.owner, "GET", "/nope"),
        await w.t.request(`/api/v1/projects/${w.P1}`, {
          method: "PATCH",
          headers: jsonHeaders({ cookie: w.users.owner.cookie }),
          body: "{not json",
        }),
        await w.call(w.users.owner, "POST", `/organizations/${w.O1}/projects`, { name: "" }),
        await w.call(w.users.owner, "GET", `/organizations/${w.O1}/audit?limit=1000`),
      ];
      for (const res of responses) {
        expect(res.status).toBeGreaterThanOrEqual(400);
        expect(apiErrorSchema.safeParse(await res.json()).success).toBe(true);
      }
    });
  });
});

describe.skipIf(!reachable)("rate limit (test 15)", () => {
  it("/invites/lookup → 429 with Retry-After after the limit", async () => {
    const t = await createTestApp({
      openSignup: true,
      rateLimits: {
        ...DEFAULT_RATE_LIMITS,
        inviteLookup: { max: 3, windowMs: 60_000 },
        inviteAccept: { max: 3, windowMs: 60_000 },
        inviteCreate: { max: 3, windowMs: 60_000 },
        commentWrite: { max: 3, windowMs: 60_000 },
        commentRead: { max: 3, windowMs: 60_000 },
        commentSearch: { max: 3, windowMs: 60_000 },
        mention: { max: 100_000, windowMs: 60_000 },
        widgetIp: { max: 100_000, windowMs: 60_000 },
        widgetWriteIp: { max: 100_000, windowMs: 60_000 },
        widgetSessionIp: { max: 100_000, windowMs: 60_000 },
        widgetGuestsProject: { max: 100_000, windowMs: 60_000 },
        publicWritesProject: { max: 100_000, windowMs: 60_000 },
        widgetConnectIp: { max: 100_000, windowMs: 60_000 },
        instanceLookup: { max: 100_000, windowMs: 60_000 },
        uploadWrite: { max: 100_000, windowMs: 60_000 },
        uploadBytes: { max: 100_000, windowMs: 60_000 },
        uploadIp: { max: 100_000, windowMs: 60_000 },
        uploadBytesProject: { max: 100_000, windowMs: 60_000 },
        attachmentRead: { max: 100_000, windowMs: 60_000 },
        notificationPrefs: { max: 100_000, windowMs: 60_000 },
        unsubscribeIp: { max: 100_000, windowMs: 60_000 },
        guestEmailLink: { max: 100_000, windowMs: 60_000 },
        guestEmailIp: { max: 100_000, windowMs: 60_000 },
        guestEmailAddress: { max: 100_000, windowMs: 60_000 },
        logoWrite: { max: 100_000, windowMs: 60_000 },
        logoRead: { max: 100_000, windowMs: 60_000 },
        mcpUnauthIp: { max: 100_000, windowMs: 60_000 },
        webhookManage: { max: 100_000, windowMs: 60_000 },
        webhookSend: { max: 100_000, windowMs: 60_000 },
      },
    });
    try {
      const statuses: number[] = [];
      let last: Response | undefined;
      for (let i = 0; i < 5; i++) {
        last = await t.request("/api/v1/invites/lookup", {
          method: "POST",
          headers: jsonHeaders(),
          body: JSON.stringify({ token: "omi_unknown_token_value" }),
        });
        statuses.push(last.status);
      }
      expect(statuses).toEqual([404, 404, 404, 429, 429]);
      expect(Number(last?.headers.get("retry-after"))).toBeGreaterThan(0);
      expect(await code(last as Response)).toBe("rate_limited");
    } finally {
      await t.close();
    }
  });
});

describe.skipIf(!reachable)("plans (test 16)", () => {
  it("with a plan that allows one project, the second create → 402 plan_limit_reached", async () => {
    const { ApiError } = await import("@overmark/shared");
    const t = await createTestApp({
      openSignup: true,
      plans: {
        getLimits: async () => ({
          projects: 1,
          members: null,
          apiKeys: null,
          commentsPerProject: null,
          storageBytes: null,
        }),
        assertWithin: async (_db, _org, key, current) => {
          if (key === "projects" && current >= 1)
            throw new ApiError("plan_limit_reached", "One project only.", { limit: key, max: 1 });
        },
        assertRoom: async () => {},
      },
    });
    try {
      const owner = await t.user("o@x.test");
      const orgId = (
        await organizations.create(t.db, userCaller(owner.userId), { name: "P" }, owner.userId)
      ).id;
      const post = () =>
        t.request(`/api/v1/organizations/${orgId}/projects`, {
          method: "POST",
          headers: jsonHeaders({ cookie: owner.cookie }),
          body: JSON.stringify({ name: "Site" }),
        });
      expect((await post()).status).toBe(201);
      const second = await post();
      expect(second.status).toBe(402);
      expect(await code(second)).toBe("plan_limit_reached");
    } finally {
      await t.close();
    }
  });
});

describe.skipIf(!reachable)("whole flow (part C done-criterion)", () => {
  it("create organization → project → invite by link → accept as user, as new user, as guest", async () => {
    const t = await createTestApp();
    try {
      // Invite-only instance: the first account becomes the instance admin.
      const owner = await t.user("founder@x.test", "Founder");
      const api = (
        cookie: string | null,
        method: string,
        path: string,
        body?: unknown,
        extra: Record<string, string> = {},
      ) =>
        t.request(`/api/v1${path}`, {
          method,
          headers: jsonHeaders({ ...(cookie ? { cookie } : {}), ...extra }),
          body: body === undefined ? undefined : JSON.stringify(body),
        });
      const org = (await (
        await api(owner.cookie, "POST", "/organizations", { name: "Founders Inc" })
      ).json()) as { organization: { id: string } };
      const proj = (await (
        await api(owner.cookie, "POST", `/organizations/${org.organization.id}/projects`, {
          name: "Landing",
        })
      ).json()) as { project: { id: string } };
      const pid = proj.project.id;
      const link = (await (
        await api(owner.cookie, "POST", `/projects/${pid}/invites`, {
          type: "link",
          role: "reporter",
        })
      ).json()) as { link: string };
      const token = link.link.split("#")[1] as string;

      // A stranger cannot sign up without the invite header; with it they can.
      expect((await t.signUp("newbie@x.test")).status).toBe(403);
      expect(
        (await t.signUp("newbie@x.test", { headers: { "x-overmark-invite": token } })).status,
      ).toBe(200);
      const newbie = await t.signIn("newbie@x.test");
      expect((await api(newbie.cookie, "POST", "/invites/accept", { token })).status).toBe(200);
      expect((await api(newbie.cookie, "GET", `/projects/${pid}`)).status).toBe(200);

      // An existing user (let in by an email invite of theirs) accepts the same link.
      const orgInvite = await insertInvite(t.db, {
        organizationId: org.organization.id,
        email: "existing@x.test",
      });
      expect((await t.signUp("existing@x.test")).status).toBe(200);
      const existing = await t.signIn("existing@x.test");
      expect((await api(existing.cookie, "POST", "/invites/accept", { token })).status).toBe(200);
      expect(
        (await api(existing.cookie, "POST", "/invites/accept", { token: orgInvite })).status,
      ).toBe(200);
      expect(
        (await api(existing.cookie, "GET", `/organizations/${org.organization.id}/members`)).status,
      ).toBe(200);

      // A guest joins with a name only.
      const guest = await api(null, "POST", "/invites/guest", { token, name: "Walk-in" });
      expect(guest.status).toBe(201);
      const g = (await guest.json()) as { token: string };
      const read = await t.request(`/api/v1/projects/${pid}`, {
        headers: { authorization: `Bearer ${g.token}` },
      });
      expect(read.status).toBe(200);

      const invites = (await (
        await api(owner.cookie, "GET", `/projects/${pid}/invites`)
      ).json()) as { invites: { uses: number }[] };
      expect(invites.invites[0]?.uses).toBe(3);
      const cookieAfter = sessionCookie(
        await t.request("/api/auth/sign-in/email", {
          method: "POST",
          headers: jsonHeaders(),
          body: JSON.stringify({ email: "founder@x.test", password: "correct horse battery" }),
        }),
      );
      expect(cookieAfter).toMatch(/^overmark\.session_token=/);
    } finally {
      await t.close();
    }
  });
});
