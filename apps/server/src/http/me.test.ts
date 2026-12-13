import { newId, schema } from "@overmark/db";
import { can, canGrant, effectiveProjectRole, PROJECT_ROLES } from "@overmark/shared";
import type {
  MeResponse,
  MeSessionsResponse,
  OrganizationResponse,
  ProjectListItem,
  ProjectResponse,
} from "@overmark/shared/types";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { resolveActor } from "../auth/actor";
import { orgCan, projectCan } from "../permissions/capabilities";
import { loadProject, projectResource } from "../services/access";
import * as organizations from "../services/organizations";
import { resolveWidgetToken } from "../services/widget-connect";
import { createTestApp, jsonHeaders, type SignedIn } from "../test/harness";
import { insertInvite, userCaller } from "../test/helpers";
import { createWorld, type World } from "../test/world";
import { databaseReachable } from "../test-db";
import { generateToken, hashToken } from "../tokens";

// Dashboard design SA1 (/me fields), SA2 (personal sessions), SA3 (newAccountByName) and SA4
// (capabilities on organizations and projects).

const reachable = await databaseReachable();

const json = async <T>(res: Response) => (await res.json()) as T;

describe.skipIf(!reachable)("dashboard server additions", () => {
  let w: World;
  beforeAll(async () => {
    w = await createWorld();
  }, 60_000);
  afterAll(() => w?.t.close());

  const me = async (cred: Parameters<World["call"]>[0]) => {
    const res = await w.call(cred, "GET", "/me");
    expect(res.status).toBe(200);
    return json<MeResponse>(res);
  };

  const actorOf = async (u: SignedIn) =>
    (await resolveActor(w.t, new Headers({ cookie: u.cookie }))).actor;

  describe("SA1: GET /me", () => {
    const ALL = {
      update: true,
      delete: true,
      transfer: true,
      branding: true,
      members: true,
      apiKeys: true,
      audit: true,
      createProject: true,
    };

    it("owner: every organization capability; hasPassword; organization names on projects", async () => {
      const body = await me(w.users.owner);
      expect(body.user).toMatchObject({ email: "owner@x.test", hasPassword: true });
      expect(body.organizations).toEqual([
        { id: w.O1, name: "Org One", slug: expect.any(String), role: "owner", can: ALL },
      ]);
      // Organization creation is the instance admin's by default.
      expect(body.can).toEqual({ createOrganization: false });
    });

    it("organization admin: no delete or transfer", async () => {
      const body = await me(w.users.orgAdmin);
      expect(body.organizations[0]?.can).toEqual({ ...ALL, delete: false, transfer: false });
    });

    it("project-only users: no organizations, projects named with their organization", async () => {
      for (const [u, role] of [
        [w.users.padmin, "admin"],
        [w.users.mod, "moderator"],
        [w.users.rep, "reporter"],
      ] as const) {
        const body = await me(u);
        expect(body.organizations).toEqual([]);
        expect(body.projects).toEqual([
          { id: w.P1, organizationId: w.O1, organizationName: "Org One", name: "Shop", role },
        ]);
        expect(body.can.createOrganization).toBe(false);
        expect(body.isInstanceAdmin).toBe(false);
      }
    });

    it("instance admin without membership: may create organizations, lists none", async () => {
      const body = await me(w.users.root);
      expect(body.isInstanceAdmin).toBe(true);
      expect(body.can.createOrganization).toBe(true);
      expect(body.organizations).toEqual([]);
    });

    it("instance admin with membership: the organization with full capabilities", async () => {
      const t = await createTestApp({ openSignup: true });
      try {
        const root = await t.user("root@y.test");
        const org = await organizations.create(
          t.db,
          userCaller(root.userId),
          { name: "Mine" },
          root.userId,
        );
        const res = await t.request("/api/v1/me", { headers: { cookie: root.cookie } });
        const body = await json<MeResponse>(res);
        expect(body.isInstanceAdmin).toBe(true);
        expect(body.organizations).toEqual([
          { id: org.id, name: "Mine", slug: "mine", role: "owner", can: ALL },
        ]);
      } finally {
        await t.close();
      }
    });

    it("anyone may create organizations when the instance says so", async () => {
      await w.call(w.users.root, "PATCH", "/instance/settings", { orgCreation: "anyone" });
      try {
        expect((await me(w.users.stranger)).can.createOrganization).toBe(true);
        expect((await me(w.keys.rw)).can.createOrganization).toBe(false);
        expect((await me(w.guests.p1.token)).can.createOrganization).toBe(false);
      } finally {
        await w.call(w.users.root, "PATCH", "/instance/settings", {
          orgCreation: "instance_admin",
        });
      }
    });

    it("API key: its organization with can null, no user", async () => {
      const body = await me(w.keys.rw);
      expect(body.user).toBeNull();
      expect(body.can.createOrganization).toBe(false);
      expect(body.organizations).toEqual([
        { id: w.O1, name: "Org One", slug: expect.any(String), role: null, can: null },
      ]);
    });

    it("guest: its project with the organization name", async () => {
      const body = await me(w.guests.p1.token);
      expect(body.user).toBeNull();
      expect(body.projects).toEqual([
        {
          id: w.P1,
          organizationId: w.O1,
          organizationName: "Org One",
          name: "Shop",
          role: "reporter",
        },
      ]);
    });

    it("anonymous → 401", async () => {
      expect((await w.call(null, "GET", "/me")).status).toBe(401);
    });

    it("every organization capability equals can() for the action", async () => {
      const actions = {
        update: "org.update",
        delete: "org.delete",
        transfer: "org.transfer",
        branding: "org.branding",
        members: "org.member.manage",
        apiKeys: "org.apikey.manage",
        audit: "org.audit.read",
        createProject: "project.create",
      } as const;
      for (const u of Object.values(w.users)) {
        const actor = await actorOf(u);
        for (const org of [w.O1, w.O2]) {
          const caps = orgCan(actor, org);
          for (const [field, action] of Object.entries(actions)) {
            expect(caps[field as keyof typeof caps]).toBe(
              can(actor, action, { type: "organization", organizationId: org }).allowed,
            );
          }
        }
      }
    });

    it("hasPassword is false for an account created by a one-click invite, true after a reset", async () => {
      const t = await createTestApp({ email: true, openSignup: true });
      try {
        const owner = await t.signUp("o@z.test");
        expect(owner.status).toBe(200);
        // Email on: verify the owner first so they can sign in.
        const [u] = await t.db.select().from(schema.user).where(eq(schema.user.email, "o@z.test"));
        await t.db
          .update(schema.user)
          .set({ emailVerified: true })
          .where(eq(schema.user.id, u?.id ?? ""));
        const o = await t.signIn("o@z.test");
        const org = await organizations.create(t.db, userCaller(o.userId), { name: "Z" }, o.userId);
        const token = await insertInvite(t.db, { organizationId: org.id, email: "new@z.test" });
        await t.db
          .update(schema.invite)
          .set({ emailed: true })
          .where(eq(schema.invite.email, "new@z.test"));
        const lookup = await t.request("/api/v1/invites/lookup", {
          method: "POST",
          headers: jsonHeaders(),
          body: JSON.stringify({ token }),
        });
        expect((await json<{ newAccountByName: boolean }>(lookup)).newAccountByName).toBe(true);
        const accepted = await t.request("/api/v1/invites/accept", {
          method: "POST",
          headers: jsonHeaders(),
          body: JSON.stringify({ token, name: "New" }),
        });
        expect(accepted.status).toBe(200);
        const cookie = accepted.headers
          .getSetCookie()
          .map((c) => c.split(";")[0] ?? "")
          .find((c) => c.startsWith("overmark.session_token="));
        const before = await json<MeResponse>(
          await t.request("/api/v1/me", { headers: { cookie: cookie ?? "" } }),
        );
        expect(before.user).toMatchObject({ email: "new@z.test", hasPassword: false });
        expect(before.organizations[0]).toMatchObject({ id: org.id, role: "admin" });

        const reset = await t.request("/api/auth/request-password-reset", {
          method: "POST",
          headers: jsonHeaders(),
          body: JSON.stringify({ email: "new@z.test", redirectTo: "/reset-password" }),
        });
        expect(reset.status).toBe(200);
        const mailer = t.mailer as import("../test/harness").RecordingMailer;
        const { waitFor } = await import("../test/helpers");
        const mail = await waitFor(() => mailer.last("new@z.test", "reset-password"));
        const url = new URL((mail.payload as { url: string }).url);
        const resetToken = url.pathname.split("/").pop() ?? "";
        const done = await t.request("/api/auth/reset-password", {
          method: "POST",
          headers: jsonHeaders(),
          body: JSON.stringify({ token: resetToken, newPassword: "a brand new password" }),
        });
        expect(done.status).toBe(200);
        const signedIn = await t.signIn("new@z.test", "a brand new password");
        const after = await json<MeResponse>(
          await t.request("/api/v1/me", { headers: { cookie: signedIn.cookie } }),
        );
        expect(after.user?.hasPassword).toBe(true);
      } finally {
        await t.close();
      }
    });
  });

  describe("SA2: personal sessions", () => {
    /** A second dashboard session for `u` (another browser), with a widget token it approved. */
    const secondBrowser = async (email: string) => {
      const other = await w.t.signIn(email);
      const sessionId = (await resolveActor(w.t, new Headers({ cookie: other.cookie })))
        .sessionId as string;
      const token = generateToken("omw_");
      const id = newId();
      await w.t.db.insert(schema.widgetSession).values({
        id,
        userId: other.userId,
        authSessionId: sessionId,
        projectId: w.P1,
        origin: "https://shop.test",
        tokenHash: hashToken(token),
        expiresAt: new Date(Date.now() + 86_400_000),
      });
      return { other, sessionId, token, widgetSessionId: id };
    };

    it("lists only the caller's live sessions, never a token, the current one marked", async () => {
      const second = await secondBrowser("mod@x.test");
      const res = await w.call(w.users.mod, "GET", "/me/sessions");
      expect(res.status).toBe(200);
      const text = await res.text();
      expect(text).not.toMatch(/"token"/);
      const body = JSON.parse(text) as MeSessionsResponse;
      const mine = await w.t.db
        .select({ id: schema.session.id })
        .from(schema.session)
        .where(eq(schema.session.userId, w.users.mod.userId));
      expect(body.sessions.map((s) => s.id).sort()).toEqual(mine.map((s) => s.id).sort());
      const current = body.sessions.filter((s) => s.current);
      expect(current).toHaveLength(1);
      expect(current[0]?.id).not.toBe(second.sessionId);
      expect(body.widgetSessions).toEqual([
        expect.objectContaining({
          id: second.widgetSessionId,
          project: { id: w.P1, name: "Shop" },
          origin: "https://shop.test",
          dashboardSessionId: second.sessionId,
        }),
      ]);
      for (const s of body.sessions) {
        expect(Object.keys(s).sort()).toEqual(
          ["createdAt", "current", "expiresAt", "id", "ipAddress", "updatedAt", "userAgent"].sort(),
        );
      }
    });

    it("another user's session id → 404 and it survives", async () => {
      const victim = await secondBrowser("rep@x.test");
      const res = await w.call(w.users.mod, "DELETE", `/me/sessions/${victim.sessionId}`);
      expect(res.status).toBe(404);
      expect((await w.call(victim.other, "GET", "/me")).status).toBe(200);
      const ws = await w.call(
        w.users.mod,
        "DELETE",
        `/me/widget-sessions/${victim.widgetSessionId}`,
      );
      expect(ws.status).toBe(404);
      await expect(resolveWidgetToken(w.t.db, victim.token)).resolves.toBeTruthy();
    });

    it("the current session → 404 (sign out through Better Auth instead)", async () => {
      const u = await w.t.signIn("padmin@x.test");
      const sessionId = (await resolveActor(w.t, new Headers({ cookie: u.cookie }))).sessionId;
      expect((await w.call(u, "DELETE", `/me/sessions/${sessionId}`)).status).toBe(404);
      expect((await w.call(u, "GET", "/me")).status).toBe(200);
    });

    it("ending another session ends its cookie and the widget tokens it approved", async () => {
      const second = await secondBrowser("padmin@x.test");
      await expect(resolveWidgetToken(w.t.db, second.token)).resolves.toBeTruthy();
      const res = await w.call(w.users.padmin, "DELETE", `/me/sessions/${second.sessionId}`);
      expect(res.status).toBe(204);
      expect((await w.call(second.other, "GET", "/me")).status).toBe(401);
      await expect(resolveWidgetToken(w.t.db, second.token)).rejects.toMatchObject({
        code: "unauthenticated",
      });
    });

    it("ending a widget session ends only that token", async () => {
      const second = await secondBrowser("orgadmin@x.test");
      const res = await w.call(
        w.users.orgAdmin,
        "DELETE",
        `/me/widget-sessions/${second.widgetSessionId}`,
      );
      expect(res.status).toBe(204);
      await expect(resolveWidgetToken(w.t.db, second.token)).rejects.toMatchObject({
        code: "unauthenticated",
      });
      expect((await w.call(second.other, "GET", "/me")).status).toBe(200);
      // Gone: a second delete finds nothing.
      expect(
        (await w.call(w.users.orgAdmin, "DELETE", `/me/widget-sessions/${second.widgetSessionId}`))
          .status,
      ).toBe(404);
    });

    it("a widget token is refused outside the widget API; API keys and guests → 403; anonymous → 401", async () => {
      const second = await secondBrowser("owner@x.test");
      expect((await w.call(second.token, "GET", "/me/sessions")).status).toBe(401);
      expect((await w.call(w.keys.rw, "GET", "/me/sessions")).status).toBe(403);
      expect((await w.call(w.keys.x, "GET", "/me/sessions")).status).toBe(403);
      expect((await w.call(w.guests.p1.token, "GET", "/me/sessions")).status).toBe(403);
      expect((await w.call(null, "GET", "/me/sessions")).status).toBe(401);
      expect((await w.call(w.keys.rw, "DELETE", `/me/sessions/${second.sessionId}`)).status).toBe(
        403,
      );
      expect((await w.call(null, "DELETE", `/me/sessions/${second.sessionId}`)).status).toBe(401);
      expect(
        (await w.call(w.users.xowner, "DELETE", `/me/sessions/${second.sessionId}`)).status,
      ).toBe(404);
      expect((await w.call(second.other, "GET", "/me")).status).toBe(200);
    });

    it("a signed session bearer works like the cookie", async () => {
      const res = await w.call(
        { kind: "bearer", value: w.users.rep2.bearer },
        "GET",
        "/me/sessions",
      );
      expect(res.status).toBe(200);
    });

    it("cookie DELETE without Origin or with a foreign one → 403 csrf", async () => {
      const second = await secondBrowser("rep2@x.test");
      for (const origin of [undefined, "https://evil.test"]) {
        const res = await w.t.request(`/api/v1/me/sessions/${second.sessionId}`, {
          method: "DELETE",
          headers: { cookie: w.users.rep2.cookie, ...(origin ? { origin } : {}) },
        });
        expect(res.status).toBe(403);
        expect((await json<{ error: { code: string } }>(res)).error.code).toBe("csrf");
        const ws = await w.t.request(`/api/v1/me/widget-sessions/${second.widgetSessionId}`, {
          method: "DELETE",
          headers: { cookie: w.users.rep2.cookie, ...(origin ? { origin } : {}) },
        });
        expect(ws.status).toBe(403);
      }
      expect((await w.call(second.other, "GET", "/me")).status).toBe(200);
    });

    it("a malformed id → 404", async () => {
      expect((await w.call(w.users.rep2, "DELETE", "/me/sessions/a%00b")).status).toBe(404);
    });
  });

  describe("SA3: invite lookup newAccountByName", () => {
    const lookup = async (token: string) =>
      json<{ newAccountByName: boolean; accountExists: boolean | null }>(
        await w.call(null, "POST", "/invites/lookup", { token }),
      );
    const emailed = (email: string) =>
      w.t.db.update(schema.invite).set({ emailed: true }).where(eq(schema.invite.email, email));

    it("true only for an emailed email invite to an address without an account", async () => {
      const fresh = await insertInvite(w.t.db, { organizationId: w.O1, email: "fresh@x.test" });
      expect(await lookup(fresh)).toMatchObject({ newAccountByName: false, accountExists: false });
      await emailed("fresh@x.test");
      expect(await lookup(fresh)).toMatchObject({ newAccountByName: true, accountExists: false });

      const existing = await insertInvite(w.t.db, {
        organizationId: w.O1,
        projectId: w.P1,
        email: "stranger@x.test",
      });
      await emailed("stranger@x.test");
      expect(await lookup(existing)).toMatchObject({
        newAccountByName: false,
        accountExists: true,
      });

      const link = await insertInvite(w.t.db, { organizationId: w.O1, projectId: w.P1 });
      expect(await lookup(link)).toMatchObject({ newAccountByName: false, accountExists: null });
    });
  });

  describe("SA4: capabilities on organizations and projects", () => {
    const PROJECT_ACTIONS = {
      settings: "project.settings",
      share: "project.share",
      delete: "project.delete",
      comment: "comment.create",
      moderate: "comment.moderate",
      seeAll: "comment.read.all",
      webhooks: "project.webhooks",
    } as const;

    const expectedProjectCan = async (u: SignedIn | string, projectId: string) => {
      const actor =
        typeof u === "string"
          ? (await resolveActor(w.t, new Headers({ authorization: `Bearer ${u}` }))).actor
          : await actorOf(u);
      const p = await loadProject(w.t.db, actor, projectId);
      const r = projectResource(p.row);
      const share = can(actor, "project.share", r);
      const out: Record<string, unknown> = {
        branding: can(actor, "org.branding", {
          type: "organization",
          organizationId: r.organizationId,
        }).allowed,
        grantRoles: share.allowed
          ? PROJECT_ROLES.filter((role) => canGrant(share, effectiveProjectRole(role)))
          : [],
      };
      for (const [field, action] of Object.entries(PROJECT_ACTIONS)) {
        out[field] = can(actor, action, r).allowed;
      }
      expect(projectCan(actor, r)).toEqual(out);
      return out;
    };

    it("GET /projects/:id: can equals can() for every actor; grantRoles by role", async () => {
      const cases: [SignedIn | string, string[], string | null][] = [
        [w.users.owner, ["admin", "moderator", "reporter"], "org_owner"],
        [w.users.orgAdmin, ["admin", "moderator", "reporter"], "org_admin"],
        [w.users.padmin, ["admin", "moderator", "reporter"], "project_admin"],
        [w.users.mod, [], "moderator"],
        [w.users.rep, [], "reporter"],
        [w.users.root, ["admin", "moderator", "reporter"], "instance_admin"],
        [w.keys.ro, [], null],
      ];
      for (const [u, grant, role] of cases) {
        const res = await w.call(u, "GET", `/projects/${w.P1}`);
        expect(res.status).toBe(200);
        const body = await json<ProjectResponse>(res);
        expect(body.can).toEqual(await expectedProjectCan(u, w.P1));
        expect(body.can.grantRoles).toEqual(grant);
        expect(body.role).toBe(role);
      }
      const root = await json<ProjectResponse>(
        await w.call(w.users.root, "GET", `/projects/${w.P1}`),
      );
      expect(root.via).toBe("instance");
      expect(root.can).toMatchObject({ settings: true, delete: true, share: true });
      const mod = await json<ProjectResponse>(
        await w.call(w.users.mod, "GET", `/projects/${w.P1}`),
      );
      expect(mod.via).toBe("project");
      expect(mod.can).toMatchObject({
        settings: false,
        share: false,
        moderate: true,
        comment: true,
      });
    });

    it("GET /projects rows carry role and can", async () => {
      const rows = async (u: SignedIn | string, query = "") =>
        (await json<{ projects: ProjectListItem[] }>(await w.call(u, "GET", `/projects${query}`)))
          .projects;
      const padmin = await rows(w.users.padmin);
      expect(padmin).toHaveLength(1);
      expect(padmin[0]).toMatchObject({ id: w.P1, role: "project_admin" });
      expect(padmin[0]?.can).toEqual(await expectedProjectCan(w.users.padmin, w.P1));
      for (const row of await rows(w.users.owner, `?organizationId=${w.O1}`)) {
        expect(row.role).toBe("org_owner");
        expect(row.can).toEqual(await expectedProjectCan(w.users.owner, row.id));
      }
      const rootRows = await rows(w.users.root, `?organizationId=${w.O2}`);
      expect(rootRows.map((r) => r.role)).toEqual(["instance_admin"]);
      expect(rootRows[0]?.can.settings).toBe(true);
      const key = await rows(w.keys.ro);
      expect(key.every((r) => r.role === null && r.can.grantRoles.length === 0)).toBe(true);
      // Another organization's owner and key see none of O1's.
      expect((await rows(w.users.xowner, `?organizationId=${w.O1}`)).length).toBe(0);
      expect((await rows(w.keys.x, `?organizationId=${w.O1}`)).length).toBe(0);
    });

    it("PATCH /projects/:id answers with can", async () => {
      const res = await w.call(w.users.padmin, "PATCH", `/projects/${w.P1}`, { name: "Shop" });
      expect(res.status).toBe(200);
      const body = await json<{ can: unknown }>(res);
      expect(body.can).toEqual(await expectedProjectCan(w.users.padmin, w.P1));
      // The role just below project admin is refused.
      expect((await w.call(w.users.mod, "PATCH", `/projects/${w.P1}`, { name: "x" })).status).toBe(
        403,
      );
    });

    it("GET /organizations/:id: via and can; refusals for those below and outside", async () => {
      const owner = await json<OrganizationResponse>(
        await w.call(w.users.owner, "GET", `/organizations/${w.O1}`),
      );
      expect(owner.via).toBe("organization");
      expect(owner.can).toEqual(orgCan(await actorOf(w.users.owner), w.O1));
      const admin = await json<OrganizationResponse>(
        await w.call(w.users.orgAdmin, "GET", `/organizations/${w.O1}`),
      );
      expect(admin.via).toBe("organization");
      expect(admin.can).toMatchObject({ update: true, delete: false, transfer: false });
      const root = await json<OrganizationResponse>(
        await w.call(w.users.root, "GET", `/organizations/${w.O1}`),
      );
      expect(root.via).toBe("instance");
      expect(Object.values(root.can).every(Boolean)).toBe(true);
      expect((await w.call(w.users.padmin, "GET", `/organizations/${w.O1}`)).status).toBe(404);
      expect((await w.call(null, "GET", `/organizations/${w.O1}`)).status).toBe(401);
      expect((await w.call(w.users.xowner, "GET", `/organizations/${w.O1}`)).status).toBe(404);
      expect((await w.call(w.keys.x, "GET", `/organizations/${w.O1}`)).status).toBe(404);
      // The instance admin's read of a foreign organization is in its audit log.
      const rows = await w.t.db
        .select()
        .from(schema.auditLog)
        .where(
          and(
            eq(schema.auditLog.organizationId, w.O1),
            eq(schema.auditLog.action, "instance.access"),
          ),
        );
      expect(rows.length).toBeGreaterThan(0);
    });
  });
});
