import { schema } from "@overmark/db";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as instance from "../../services/instance";
import type { SignedIn } from "../../test/harness";
import { userCaller } from "../../test/helpers";
import { createWorld, type World } from "../../test/world";
import { databaseReachable } from "../../test-db";

// Review N3 (instance transfer revokes the old admin's invites in foreign organizations) and N10
// (project-level removal revokes only that project's invites, and the removal reports who is
// still in through the person's invites).

const reachable = await databaseReachable();

describe.skipIf(!reachable)("revocation scope", () => {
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
  const auditMeta = async (action: string, targetId: string) => {
    const rows = await w.t.db
      .select()
      .from(schema.auditLog)
      .where(and(eq(schema.auditLog.action, action), eq(schema.auditLog.targetId, targetId)));
    return rows.at(-1)?.meta;
  };
  const lookup = async (token: string) =>
    (await w.call(null, "POST", "/invites/lookup", { token })).status;

  describe("N3: transferring the instance admin", () => {
    it("revokes the old admin's invites in organizations they are not a member of, not in their own", async () => {
      const { root, xowner } = w.users;
      // A foreign organization: the admin acts there via the instance role.
      const foreign = await tokenOf(
        await w.call(root, "POST", `/organizations/${w.O2}/invites`, {
          type: "link",
          role: "admin",
          expiresInDays: 365,
        }),
      );
      const foreignProject = await tokenOf(
        await w.call(root, "POST", `/projects/${w.X1}/invites`, { type: "link", role: "admin" }),
      );
      // An organization the admin is a member of: that invite rests on the membership.
      const created = await w.call(root, "POST", "/organizations", { name: "Root's own" });
      const own = ((await created.json()) as { organization: { id: string } }).organization.id;
      const ownInvite = await tokenOf(
        await w.call(root, "POST", `/organizations/${own}/invites`, {
          type: "link",
          role: "admin",
        }),
      );

      // The fresh-session rule needs a cookie session from the last 15 minutes: root's is.
      const res = await w.call(root, "POST", "/instance/transfer", { userId: xowner.userId });
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({
        admin: { id: xowner.userId },
        invitesRevoked: 2,
      });
      expect(await auditMeta("instance.transfer", xowner.userId)).toMatchObject({
        from: root.userId,
        to: xowner.userId,
        invitesRevoked: 2,
      });
      expect(await lookup(foreign)).toBe(410);
      expect(await lookup(foreignProject)).toBe(410);
      expect(await lookup(ownInvite)).toBe(200);
      expect((await w.call(root, "POST", "/invites/accept", { token: foreign })).status).toBe(410);
      expect((await w.call(root, "GET", `/organizations/${w.O2}/members`)).status).toBe(404);

      // Hand it back so the rest of the world keeps its shape.
      await instance.transferAdmin(w.t.db, userCaller(xowner.userId), root.userId, {
        emailEnabled: false,
      });
    });
  });

  describe("V6: the transfer reports what the old admin left behind in foreign organizations", () => {
    it("counts keys, accounts and guests, and keeps invites backed by a project role", async () => {
      const { root, xowner } = w.users;
      // Foreign organization O2 through the instance role: an API key, an organization link
      // that someone joins, a project reporter link that an account and a guest use.
      const key = await w.call(root, "POST", `/organizations/${w.O2}/api-keys`, { name: "stash" });
      expect(key.status).toBe(201);
      const orgLink = await tokenOf(
        await w.call(root, "POST", `/organizations/${w.O2}/invites`, {
          type: "link",
          role: "admin",
        }),
      );
      const joiner = await w.t.user("v6-joiner@x.test");
      expect((await w.call(joiner, "POST", "/invites/accept", { token: orgLink })).status).toBe(
        200,
      );
      const projLink = await tokenOf(
        await w.call(root, "POST", `/projects/${w.X1}/invites`, {
          type: "link",
          role: "reporter",
        }),
      );
      const reporter = await w.t.user("v6-reporter@x.test");
      expect((await w.call(reporter, "POST", "/invites/accept", { token: projLink })).status).toBe(
        200,
      );
      expect(
        (await w.call(null, "POST", "/invites/guest", { token: projLink, name: "V6 guest" }))
          .status,
      ).toBe(201);
      // O1's project P1, where the old admin also holds a direct project admin role: that
      // invite rests on the role, not on the instance, and stays.
      await w.t.db
        .insert(schema.projectMember)
        .values({ projectId: w.P1, userId: root.userId, role: "admin" });
      const backed = await tokenOf(
        await w.call(root, "POST", `/projects/${w.P1}/invites`, { type: "link", role: "admin" }),
      );
      // A key in O1, where the old admin is not a member either: counted too.
      expect(
        (await w.call(root, "POST", `/organizations/${w.O1}/api-keys`, { name: "o1 stash" }))
          .status,
      ).toBe(201);

      const res = await w.call(root, "POST", "/instance/transfer", { userId: xowner.userId });
      expect(res.status).toBe(200);
      const expected = {
        invitesRevoked: 2,
        apiKeysCreated: 2,
        joinedThroughInvites: 2,
        guestsCreated: 1,
      };
      expect(await res.json()).toEqual({
        admin: expect.objectContaining({ id: xowner.userId }),
        ...expected,
      });
      expect(await auditMeta("instance.transfer", xowner.userId)).toMatchObject({
        from: root.userId,
        ...expected,
      });
      expect(await lookup(orgLink)).toBe(410);
      expect(await lookup(projLink)).toBe(410);
      expect(await lookup(backed)).toBe(200);

      await instance.transferAdmin(w.t.db, userCaller(xowner.userId), root.userId, {
        emailEnabled: false,
      });
      await w.t.db
        .delete(schema.projectMember)
        .where(
          and(
            eq(schema.projectMember.projectId, w.P1),
            eq(schema.projectMember.userId, root.userId),
          ),
        );
    });
  });

  describe("N10: project-level removal is scoped to the project", () => {
    const projectRole = (u: SignedIn, projectId: string, role: string) =>
      w.t.db.insert(schema.projectMember).values({ projectId, userId: u.userId, role });

    it("an organization admin's leftover project role: removing it revokes nothing", async () => {
      const u = await w.t.user("n10-orgadmin@x.test");
      const join = await tokenOf(
        await w.call(w.users.owner, "POST", `/organizations/${w.O1}/invites`, {
          type: "link",
          role: "admin",
          maxUses: 1,
        }),
      );
      expect((await w.call(u, "POST", "/invites/accept", { token: join })).status).toBe(200);
      await projectRole(u, w.P1, "reporter");
      const orgInvite = await tokenOf(
        await w.call(u, "POST", `/organizations/${w.O1}/invites`, { type: "link", role: "admin" }),
      );
      const p2Invite = await tokenOf(
        await w.call(u, "POST", `/projects/${w.P2}/invites`, { type: "link", role: "admin" }),
      );
      const p1Invite = await tokenOf(
        await w.call(u, "POST", `/projects/${w.P1}/invites`, { type: "link", role: "admin" }),
      );
      // The project admin of P1 removes the leftover reporter row.
      const res = await w.call(w.users.padmin, "DELETE", `/projects/${w.P1}/members/${u.userId}`);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({
        removed: {
          invitesRevoked: 0,
          joinedThroughInvites: 0,
          guestsCreated: 0,
          threadsUnassigned: 0,
        },
      });
      for (const token of [orgInvite, p2Invite, p1Invite]) expect(await lookup(token)).toBe(200);
    });

    it("a project admin without an organization role: removal revokes only that project's invites", async () => {
      const u = await w.t.user("n10-padmin@x.test");
      await projectRole(u, w.P1, "admin");
      await projectRole(u, w.P2, "admin");
      const p1 = await tokenOf(
        await w.call(u, "POST", `/projects/${w.P1}/invites`, { type: "link", role: "reporter" }),
      );
      const p2 = await tokenOf(
        await w.call(u, "POST", `/projects/${w.P2}/invites`, { type: "link", role: "admin" }),
      );
      // Someone joins through the P1 link as an account, two as guests.
      const joiner = await w.t.user("n10-joiner@x.test");
      expect((await w.call(joiner, "POST", "/invites/accept", { token: p1 })).status).toBe(200);
      for (const name of ["G1", "G2"]) {
        const res = await w.call(null, "POST", "/invites/guest", { token: p1, name });
        expect(res.status).toBe(201);
      }

      const res = await w.call(w.users.owner, "DELETE", `/projects/${w.P1}/members/${u.userId}`);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({
        removed: {
          invitesRevoked: 1,
          joinedThroughInvites: 1,
          guestsCreated: 2,
          threadsUnassigned: 0,
        },
      });
      expect(await auditMeta("project_member.remove", u.userId)).toMatchObject({
        invitesRevoked: 1,
        joinedThroughInvites: 1,
        guestsCreated: 2,
      });
      expect(await lookup(p1)).toBe(410);
      expect(await lookup(p2)).toBe(200);
      // Those who joined stay (design §12 question 7); the remover decides one by one.
      expect((await w.call(joiner, "GET", `/projects/${w.P1}`)).status).toBe(200);
    });

    it("demotion of a project admin without an organization role revokes only that project's invites", async () => {
      const u = await w.t.user("n10-demote@x.test");
      await projectRole(u, w.P1, "admin");
      await projectRole(u, w.P2, "admin");
      const p1 = await tokenOf(
        await w.call(u, "POST", `/projects/${w.P1}/invites`, { type: "link", role: "admin" }),
      );
      const p2 = await tokenOf(
        await w.call(u, "POST", `/projects/${w.P2}/invites`, { type: "link", role: "admin" }),
      );
      const res = await w.call(w.users.owner, "PATCH", `/projects/${w.P1}/members/${u.userId}`, {
        role: "reporter",
      });
      expect(await res.json()).toMatchObject({ invitesRevoked: 1 });
      expect(await lookup(p1)).toBe(410);
      expect(await lookup(p2)).toBe(200);
    });

    it("V3: organization removal counts organization admins who joined through the person's invites", async () => {
      // The report's reproduction: an admin's organization link makes a second admin; the
      // owner removes the first. The second stays (product rule) and the remover is told.
      const u = await w.t.user("v3-admin@x.test");
      const join = await tokenOf(
        await w.call(w.users.owner, "POST", `/organizations/${w.O1}/invites`, {
          type: "link",
          role: "admin",
          maxUses: 1,
        }),
      );
      expect((await w.call(u, "POST", "/invites/accept", { token: join })).status).toBe(200);
      const theirs = await tokenOf(
        await w.call(u, "POST", `/organizations/${w.O1}/invites`, { type: "link", role: "admin" }),
      );
      const second = await w.t.user("v3-second@x.test");
      const third = await w.t.user("v3-third@x.test");
      for (const who of [second, third]) {
        expect((await w.call(who, "POST", "/invites/accept", { token: theirs })).status).toBe(200);
      }
      // The third also takes a project link of the person: still one person.
      const proj = await tokenOf(
        await w.call(u, "POST", `/projects/${w.P2}/invites`, { type: "link", role: "admin" }),
      );
      expect((await w.call(third, "POST", "/invites/accept", { token: proj })).status).toBe(200);
      // Someone who joined through the person's link and has left since is not counted.
      const gone = await w.t.user("v3-gone@x.test");
      expect((await w.call(gone, "POST", "/invites/accept", { token: theirs })).status).toBe(200);
      expect(
        (await w.call(gone, "DELETE", `/organizations/${w.O1}/members/${gone.userId}`)).status,
      ).toBe(200);

      const res = await w.call(
        w.users.owner,
        "DELETE",
        `/organizations/${w.O1}/members/${u.userId}`,
      );
      expect(res.status).toBe(200);
      expect(((await res.json()) as { removed: unknown }).removed).toMatchObject({
        invitesRevoked: 2,
        joinedThroughInvites: 2,
        guestsCreated: 0,
      });
      expect(await auditMeta("member.remove", u.userId)).toMatchObject({
        invitesRevoked: 2,
        joinedThroughInvites: 2,
      });
      // Whoever joined stays, as before; the remover decides.
      const members = await w.call(second, "GET", `/organizations/${w.O1}/members`);
      expect(members.status).toBe(200);
      // Clean up for the other tests in this world.
      for (const who of [second, third]) {
        await w.call(w.users.owner, "DELETE", `/organizations/${w.O1}/members/${who.userId}`);
      }
    });

    it("organization removal reports accounts and guests that joined through the person's invites", async () => {
      const u = await w.t.user("n10-orgremove@x.test");
      const join = await tokenOf(
        await w.call(w.users.owner, "POST", `/organizations/${w.O1}/invites`, {
          type: "link",
          role: "admin",
          maxUses: 1,
        }),
      );
      expect((await w.call(u, "POST", "/invites/accept", { token: join })).status).toBe(200);
      const link = await tokenOf(
        await w.call(u, "POST", `/projects/${w.P2}/invites`, { type: "link", role: "reporter" }),
      );
      const joiner = await w.t.user("n10-orgjoiner@x.test");
      expect((await w.call(joiner, "POST", "/invites/accept", { token: link })).status).toBe(200);
      await w.call(null, "POST", "/invites/guest", { token: link, name: "Guesty" });
      const res = await w.call(
        w.users.owner,
        "DELETE",
        `/organizations/${w.O1}/members/${u.userId}`,
      );
      expect(res.status).toBe(200);
      expect(((await res.json()) as { removed: unknown }).removed).toMatchObject({
        invitesRevoked: 1,
        joinedThroughInvites: 1,
        guestsCreated: 1,
      });
      expect(await auditMeta("member.remove", u.userId)).toMatchObject({
        joinedThroughInvites: 1,
        guestsCreated: 1,
      });
    });
  });
});
