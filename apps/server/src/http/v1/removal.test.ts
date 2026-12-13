import { schema } from "@overmark/db";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { resolveActor } from "../../auth/actor";
import { authorize, createInstanceAccessLog } from "../../permissions/authorize";
import { createPlans } from "../../plans";
import { loadOrganization, loadProject } from "../../services/access";
import * as branding from "../../services/branding";
import * as organizations from "../../services/organizations";
import * as projects from "../../services/projects";
import type { SignedIn } from "../../test/harness";
import { insertInvite, insertProject, serviceDeps, userCaller } from "../../test/helpers";
import { createWorld, type World } from "../../test/world";
import { databaseReachable } from "../../test-db";
import { hashToken } from "../../tokens";

// What a person can still do after they are removed or demoted (review H2, H3).

const reachable = await databaseReachable();
const PUBLIC = "http://localhost:3100";

describe.skipIf(!reachable)("after removal or demotion", () => {
  let w: World;
  beforeAll(async () => {
    w = await createWorld();
  });
  afterAll(() => w?.t.close());

  const tokenOf = async (res: Response) => {
    expect(res.status).toBe(201);
    const { link } = (await res.json()) as { link: string };
    return link.split("#")[1] ?? "";
  };
  const auditRow = async (action: string, targetId: string) => {
    const rows = await w.t.db
      .select()
      .from(schema.auditLog)
      .where(and(eq(schema.auditLog.action, action), eq(schema.auditLog.targetId, targetId)));
    return rows.at(-1);
  };
  const fresh = async (email: string) => w.t.user(email);
  const projectRole = async (u: SignedIn, projectId: string, role: string) =>
    w.t.db.insert(schema.projectMember).values({ projectId, userId: u.userId, role });
  const joinOrg = async (u: SignedIn) => {
    const token = await tokenOf(
      await w.call(w.users.owner, "POST", `/organizations/${w.O1}/invites`, {
        type: "link",
        role: "admin",
        maxUses: 1,
      }),
    );
    expect((await w.call(u, "POST", "/invites/accept", { token })).status).toBe(200);
  };

  describe("H2: removing an organization member removes their project roles there", () => {
    it("a project admin who became organization admin keeps nothing after removal", async () => {
      const u = await fresh("h2@x.test");
      await projectRole(u, w.P1, "admin");
      await joinOrg(u);
      const res = await w.call(
        w.users.owner,
        "DELETE",
        `/organizations/${w.O1}/members/${u.userId}`,
      );
      expect(res.status).toBe(200);
      expect(
        ((await res.json()) as { removed: { projectRolesRemoved: number } }).removed,
      ).toMatchObject({
        projectRolesRemoved: 1,
      });

      expect((await w.call(u, "GET", `/organizations/${w.O1}`)).status).toBe(404);
      expect((await w.call(u, "GET", `/projects/${w.P1}`)).status).toBe(404);
      expect(
        (await w.call(u, "PATCH", `/projects/${w.P1}`, { allowedDomains: ["evil.example"] }))
          .status,
      ).toBe(404);
      expect(
        (await w.call(u, "POST", `/projects/${w.P1}/invites`, { type: "link", role: "admin" }))
          .status,
      ).toBe(404);
      expect((await auditRow("member.remove", u.userId))?.meta).toMatchObject({
        projectRolesRemoved: 1,
      });
    });

    it("project roles in another organization's projects stay", async () => {
      const u = await fresh("h2b@x.test");
      await projectRole(u, w.P1, "reporter");
      await projectRole(u, w.X1, "moderator");
      await joinOrg(u);
      await w.call(w.users.owner, "DELETE", `/organizations/${w.O1}/members/${u.userId}`);
      const rows = await w.t.db
        .select()
        .from(schema.projectMember)
        .where(eq(schema.projectMember.userId, u.userId));
      expect(rows.map((r) => [r.projectId, r.role])).toEqual([[w.X1, "moderator"]]);
    });
  });

  describe("H3: invites a person created stop working when they lose their place", () => {
    it("organization: removal revokes their links and the response counts their API keys", async () => {
      const u = await fresh("h3org@x.test");
      await joinOrg(u);
      const own = await tokenOf(
        await w.call(u, "POST", `/organizations/${w.O1}/invites`, {
          type: "link",
          role: "admin",
          expiresInDays: 365,
        }),
      );
      const proj = await tokenOf(
        await w.call(u, "POST", `/projects/${w.P2}/invites`, { type: "link", role: "admin" }),
      );
      const key = await w.call(u, "POST", `/organizations/${w.O1}/api-keys`, { name: "theirs" });
      expect(key.status).toBe(201);

      const res = await w.call(
        w.users.owner,
        "DELETE",
        `/organizations/${w.O1}/members/${u.userId}`,
      );
      expect(res.status).toBe(200);
      expect(((await res.json()) as { removed: unknown }).removed).toEqual({
        projectRolesRemoved: 0,
        invitesRevoked: 2,
        apiKeysCreated: 1,
        joinedThroughInvites: 0,
        guestsCreated: 0,
        threadsUnassigned: 0,
      });
      expect((await auditRow("member.remove", u.userId))?.meta).toMatchObject({
        invitesRevoked: 2,
        apiKeysCreated: 1,
      });

      for (const token of [own, proj]) {
        const accept = await w.call(u, "POST", "/invites/accept", { token });
        expect(accept.status).toBe(410);
      }
      expect((await w.call(u, "GET", `/organizations/${w.O1}/members`)).status).toBe(404);
      // Someone else's invite is untouched.
      const other = await tokenOf(
        await w.call(w.users.orgAdmin, "POST", `/organizations/${w.O1}/invites`, {
          type: "link",
          role: "admin",
        }),
      );
      expect((await w.call(u, "POST", "/invites/accept", { token: other })).status).toBe(200);
      await w.call(w.users.owner, "DELETE", `/organizations/${w.O1}/members/${u.userId}`);
    });

    it("organization: leaving on one's own revokes them too", async () => {
      const u = await fresh("h3leave@x.test");
      await joinOrg(u);
      const own = await tokenOf(
        await w.call(u, "POST", `/organizations/${w.O1}/invites`, { type: "link", role: "admin" }),
      );
      const res = await w.call(u, "DELETE", `/organizations/${w.O1}/members/${u.userId}`);
      expect(res.status).toBe(200);
      expect(
        ((await res.json()) as { removed: { invitesRevoked: number } }).removed.invitesRevoked,
      ).toBe(1);
      expect((await w.call(u, "POST", "/invites/accept", { token: own })).status).toBe(410);
    });

    it("project: lowering a project admin revokes their links", async () => {
      const u = await fresh("h3demote@x.test");
      await projectRole(u, w.P1, "admin");
      const stash = await tokenOf(
        await w.call(u, "POST", `/projects/${w.P1}/invites`, { type: "link", role: "admin" }),
      );
      const res = await w.call(w.users.owner, "PATCH", `/projects/${w.P1}/members/${u.userId}`, {
        role: "reporter",
      });
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ member: { role: "reporter" }, invitesRevoked: 1 });
      expect((await auditRow("project_member.update", u.userId))?.meta).toMatchObject({
        from: "admin",
        to: "reporter",
        invitesRevoked: 1,
      });
      expect((await w.call(u, "POST", "/invites/accept", { token: stash })).status).toBe(410);
      const [row] = await w.t.db
        .select()
        .from(schema.projectMember)
        .where(
          and(eq(schema.projectMember.projectId, w.P1), eq(schema.projectMember.userId, u.userId)),
        );
      expect(row?.role).toBe("reporter");
    });

    it("project: raising a role revokes nothing", async () => {
      const u = await fresh("h3raise@x.test");
      await projectRole(u, w.P1, "moderator");
      // An invite from an earlier stint as project admin.
      const token = await insertInvite(w.t.db, { organizationId: w.O1, projectId: w.P1 });
      await w.t.db
        .update(schema.invite)
        .set({ invitedBy: u.userId })
        .where(eq(schema.invite.tokenHash, hashToken(token)));
      const res = await w.call(w.users.owner, "PATCH", `/projects/${w.P1}/members/${u.userId}`, {
        role: "admin",
      });
      expect(await res.json()).toMatchObject({ invitesRevoked: 0 });
      expect((await w.call(null, "POST", "/invites/lookup", { token })).status).toBe(200);
    });

    it("project: removal revokes their links", async () => {
      const u = await fresh("h3remove@x.test");
      await projectRole(u, w.P1, "admin");
      const stash = await tokenOf(
        await w.call(u, "POST", `/projects/${w.P1}/invites`, { type: "link", role: "admin" }),
      );
      const res = await w.call(w.users.owner, "DELETE", `/projects/${w.P1}/members/${u.userId}`);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({
        removed: {
          invitesRevoked: 1,
          joinedThroughInvites: 0,
          guestsCreated: 0,
          threadsUnassigned: 0,
        },
      });
      expect((await auditRow("project_member.remove", u.userId))?.meta).toMatchObject({
        invitesRevoked: 1,
      });
      expect((await w.call(u, "POST", "/invites/accept", { token: stash })).status).toBe(410);
    });

    it("project: leaving revokes them too", async () => {
      const u = await fresh("h3pleave@x.test");
      await projectRole(u, w.P1, "admin");
      const stash = await tokenOf(
        await w.call(u, "POST", `/projects/${w.P1}/invites`, { type: "link", role: "admin" }),
      );
      const res = await w.call(u, "DELETE", `/projects/${w.P1}/members/${u.userId}`);
      expect(await res.json()).toEqual({
        removed: {
          invitesRevoked: 1,
          joinedThroughInvites: 0,
          guestsCreated: 0,
          threadsUnassigned: 0,
        },
      });
      const lookup = await w.call(null, "POST", "/invites/lookup", { token: stash });
      expect(lookup.status).toBe(410);
    });
  });
  describe("V1: organization update and delete, project delete and branding re-check the caller", () => {
    // The route authorizes, then the person is removed (or hands over ownership), then the
    // service runs: as if it had waited for its row while the removal committed.
    const deps = () => ({
      db: w.t.db,
      auth: w.t.auth,
      config: w.t.config,
      mailer: w.t.mailer,
      plans: createPlans(w.t.config),
      instanceAccess: createInstanceAccessLog(),
    });
    const authorizedAs = async (u: SignedIn) => {
      const resolved = await resolveActor(w.t, new Headers({ cookie: u.cookie }));
      return { actor: resolved.actor, label: resolved.label, ip: null };
    };
    const newOrg = async (name: string) => {
      const owner = await fresh(`${name}-owner@x.test`);
      const admin = await fresh(`${name}-admin@x.test`);
      const org = await organizations.create(
        w.t.db,
        userCaller(owner.userId),
        { name },
        owner.userId,
      );
      await organizations.addMember(w.t.db, org.id, admin.userId);
      const projectId = await insertProject(w.t.db, org.id, `${name} site`);
      return { owner, admin, orgId: org.id, projectId };
    };
    const orgRow = async (id: string) =>
      (await w.t.db.select().from(schema.organization).where(eq(schema.organization.id, id)))[0];

    it("a removed admin's rename, branding change and project deletion are refused", async () => {
      const { owner, admin, orgId, projectId } = await newOrg("v1-removed");
      const ra = await authorizedAs(admin);
      const o = await loadOrganization(w.t.db, ra.actor, orgId);
      const p = await loadProject(w.t.db, ra.actor, projectId);
      const asUpdate = await authorize(deps(), ra, "org.update", o.resource);
      const asBranding = await authorize(deps(), ra, "org.branding", o.resource);
      const asDelete = await authorize(deps(), ra, "project.delete", p.resource);
      await organizations.removeMember(
        serviceDeps(w.t),
        userCaller(owner.userId),
        orgId,
        admin.userId,
      );

      await expect(
        organizations.update(w.t.db, asUpdate.caller, orgId, { name: "Renamed" }),
      ).rejects.toMatchObject({ code: "not_found" });
      await expect(
        branding.put(
          w.t.db,
          asBranding.caller,
          { organizationId: orgId },
          { brandName: "Evil" },
          PUBLIC,
        ),
      ).rejects.toMatchObject({ code: "not_found" });
      await expect(
        branding.put(
          w.t.db,
          asBranding.caller,
          { organizationId: orgId, projectId },
          { brandName: "Evil" },
          PUBLIC,
        ),
      ).rejects.toMatchObject({ code: "not_found" });
      await expect(
        projects.remove(w.t.db, asDelete.caller, { organizationId: orgId, projectId }),
      ).rejects.toMatchObject({ code: "not_found" });

      expect((await orgRow(orgId))?.name).toBe("v1-removed");
      expect(
        (await branding.get(w.t.db, { organizationId: orgId }, PUBLIC)).branding.brandName,
      ).toBe(null);
      const left = await w.t.db
        .select()
        .from(schema.project)
        .where(eq(schema.project.id, projectId));
      expect(left).toHaveLength(1);
      const audited = await w.t.db
        .select()
        .from(schema.auditLog)
        .where(
          and(eq(schema.auditLog.organizationId, orgId), eq(schema.auditLog.actorId, admin.userId)),
        );
      expect(audited).toEqual([]);
    });

    it("an owner who handed over ownership cannot delete the organization", async () => {
      const { owner, admin, orgId } = await newOrg("v1-transferred");
      const ra = await authorizedAs(owner);
      const o = await loadOrganization(w.t.db, ra.actor, orgId);
      const { caller } = await authorize(deps(), ra, "org.delete", o.resource);
      await organizations.transferOwnership(w.t.db, userCaller(owner.userId), orgId, admin.userId);
      await expect(organizations.remove(w.t.db, caller, orgId)).rejects.toMatchObject({
        code: "forbidden",
      });
      expect(await orgRow(orgId)).toBeDefined();
    });

    it("organization creation re-checks the instance setting and the instance admin role", async () => {
      // The fifth write service found unchecked while looking for V1's omission.
      const u = await fresh("v1-creator@x.test");
      const ra = await authorizedAs(u);
      await w.t.db
        .insert(schema.instanceSetting)
        .values({ key: "settings", value: { signup: "open", orgCreation: "anyone" } })
        .onConflictDoUpdate({
          target: schema.instanceSetting.key,
          set: { value: { signup: "open", orgCreation: "anyone" } },
        });
      const { caller } = await authorize(deps(), ra, "org.create", {
        type: "instance",
        orgCreation: "anyone",
      });
      await w.t.db
        .update(schema.instanceSetting)
        .set({ value: { signup: "open", orgCreation: "instance_admin" } })
        .where(eq(schema.instanceSetting.key, "settings"));
      try {
        await expect(
          organizations.create(w.t.db, caller, { name: "Too late" }, u.userId, {
            recheck: w.t.config,
          }),
        ).rejects.toMatchObject({ code: "forbidden" });
      } finally {
        await w.t.db
          .update(schema.instanceSetting)
          .set({ value: { signup: "open" } })
          .where(eq(schema.instanceSetting.key, "settings"));
      }
    });

    it.each([
      ["rename", "organization", "PATCH", ""],
      ["branding", "branding", "PUT", "/branding"],
      ["project delete", "project", "DELETE", ""],
    ] as const)(
      "over HTTP: a %s that waits for its row while the removal commits is refused",
      async (label, table, method, suffix) => {
        // A second session holds the row the write needs, as any concurrent writer would; the
        // write is authorized and then waits; the owner removes the admin (which must not wait
        // for the write); the hold ends; the write is refused and changed nothing.
        const { owner, admin, orgId, projectId } = await newOrg(
          `v1-held-${label.replace(" ", "-")}`,
        );
        await w.call(owner, "PUT", `/organizations/${orgId}/branding`, { brandName: "Original" });
        const { default: postgres } = await import("postgres");
        const other = postgres(w.t.url, { max: 1, onnotice: () => {} });
        try {
          let release = () => {};
          const holding = new Promise<void>((resolve) => {
            release = resolve;
          });
          let locked = () => {};
          const isLocked = new Promise<void>((resolve) => {
            locked = resolve;
          });
          const hold = other.begin(async (sql) => {
            if (table === "organization") {
              await sql`select 1 from organization where id = ${orgId} for update`;
            } else if (table === "branding") {
              await sql`select 1 from branding where organization_id = ${orgId} and project_id is null for update`;
            } else {
              await sql`select 1 from project where id = ${projectId} for update`;
            }
            locked();
            await holding;
          });
          await isLocked;
          const path =
            table === "project" ? `/projects/${projectId}` : `/organizations/${orgId}${suffix}`;
          const body =
            method === "PATCH"
              ? { name: "Late rename" }
              : method === "PUT"
                ? { brandName: "Evil brand" }
                : undefined;
          const write = w.call(admin, method, path, body);
          await new Promise((resolve) => setTimeout(resolve, 200));
          const started = Date.now();
          const removal = await w.call(
            owner,
            "DELETE",
            `/organizations/${orgId}/members/${admin.userId}`,
          );
          expect(removal.status).toBe(200);
          expect(Date.now() - started).toBeLessThan(150);
          release();
          await hold;
          expect((await write).status).toBe(404);
          expect((await orgRow(orgId))?.name).toBe(`v1-held-${label.replace(" ", "-")}`);
          expect(
            (await branding.get(w.t.db, { organizationId: orgId }, PUBLIC)).branding.brandName,
          ).toBe("Original");
          const left = await w.t.db
            .select()
            .from(schema.project)
            .where(eq(schema.project.id, projectId));
          expect(left).toHaveLength(1);
        } finally {
          await other.end({ timeout: 1 });
        }
      },
    );
  });
});
