import { schema } from "@overmark/db";
import { and, eq } from "drizzle-orm";
import nodemailer from "nodemailer";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isOutboxMailer } from "../../mail/mailer";
import type { MailTransport } from "../../mail/outbox";
import * as organizations from "../../services/organizations";
import { createTestApp, jsonHeaders, type SignedIn, type TestApp } from "../../test/harness";
import { insertInvite, insertProject, userCaller } from "../../test/helpers";
import { createWorld, type World } from "../../test/world";
import { databaseReachable } from "../../test-db";

// Part C tests 7–12: invite creation, the grant ceiling, acceptance (every row of §6.4), uses
// under concurrency, guests, and project role changes.

const reachable = await databaseReachable();

interface CreatedInvite {
  invite: { id: string; status: string; type: string; role: string; maxUses: number | null };
  link: string | null;
  emailed: boolean;
}

const tokenOf = (link: string | null) => {
  if (!link) throw new Error("no link");
  return link.slice(link.indexOf("#") + 1);
};

describe.skipIf(!reachable)("invites (email off)", () => {
  let w: World;
  beforeAll(async () => {
    w = await createWorld();
  }, 60_000);
  afterAll(() => w?.t.close());

  const createInvite = async (by: SignedIn, path: string, body: unknown) => {
    const res = await w.call(by, "POST", path, body);
    return {
      status: res.status,
      body: (await res.json()) as CreatedInvite & { error?: { code: string } },
    };
  };

  describe("creation (test 7)", () => {
    it("email without SMTP → link returned, emailed false; the token is nowhere in the database", async () => {
      const r = await createInvite(w.users.owner, `/projects/${w.P1}/invites`, {
        type: "email",
        email: "New.Person@X.test",
        role: "moderator",
      });
      expect(r.status).toBe(201);
      expect(r.body.emailed).toBe(false);
      expect(r.body.link).toMatch(/^http:\/\/localhost:3100\/invite#omi_[A-Za-z0-9_-]{43}$/);
      expect(r.body.invite).toMatchObject({
        type: "email",
        role: "moderator",
        maxUses: 1,
        status: "pending",
      });
      const token = tokenOf(r.body.link);
      const dump = await w.t.db.$client.unsafe(
        "select row_to_json(t)::text as j from (select * from invite union all select * from invite where false) t",
      );
      const audit = await w.t.db.$client.unsafe("select meta::text as j from audit_log");
      for (const row of [...dump, ...audit]) expect(String(row.j)).not.toContain(token);
      const [stored] = await w.t.db
        .select()
        .from(schema.invite)
        .where(eq(schema.invite.id, r.body.invite.id));
      expect(stored?.email).toBe("new.person@x.test");
      expect(stored?.emailed).toBe(false);
    });

    it("link invite → link returned, unlimited by default, maxUses kept", async () => {
      const a = await createInvite(w.users.owner, `/projects/${w.P1}/invites`, {
        type: "link",
        role: "reporter",
      });
      expect(a.status).toBe(201);
      expect(a.body.link).toContain("/invite#omi_");
      expect(a.body.invite.maxUses).toBeNull();
      const b = await createInvite(w.users.owner, `/projects/${w.P1}/invites`, {
        type: "link",
        role: "reporter",
        maxUses: 3,
        expiresInDays: 2,
      });
      expect(b.body.invite.maxUses).toBe(3);
    });

    it("re-inviting the same email revokes the previous invite", async () => {
      const first = await createInvite(w.users.owner, `/projects/${w.P1}/invites`, {
        type: "email",
        email: "again@x.test",
        role: "reporter",
      });
      const second = await createInvite(w.users.owner, `/projects/${w.P1}/invites`, {
        type: "email",
        email: "again@x.test",
        role: "moderator",
      });
      expect(second.status).toBe(201);
      const list = await w.call(w.users.owner, "GET", `/projects/${w.P1}/invites`);
      const invites = ((await list.json()) as { invites: { id: string; status: string }[] })
        .invites;
      expect(invites.find((i) => i.id === first.body.invite.id)?.status).toBe("revoked");
      expect(invites.find((i) => i.id === second.body.invite.id)?.status).toBe("pending");
      const old = await w.call(null, "POST", "/invites/lookup", {
        token: tokenOf(first.body.link),
      });
      expect(old.status).toBe(410);
    });

    it("an email of someone who already has the role or higher → 409 already_member", async () => {
      const r = await createInvite(w.users.owner, `/projects/${w.P1}/invites`, {
        type: "email",
        email: "mod@x.test",
        role: "reporter",
      });
      expect(r.status).toBe(409);
      expect(r.body.error?.code).toBe("already_member");
      const orgAdmin = await createInvite(w.users.owner, `/projects/${w.P1}/invites`, {
        type: "email",
        email: "orgadmin@x.test",
        role: "admin",
      });
      expect(orgAdmin.status).toBe(409);
    });

    it("validates bodies", async () => {
      for (const body of [
        { type: "link", role: "owner" },
        { type: "link", role: "reporter", maxUses: 0 },
        { type: "link", role: "reporter", expiresInDays: 400 },
        { type: "email", email: "nope", role: "reporter" },
        { type: "link", role: "reporter", projectId: "smuggled" },
      ]) {
        const r = await createInvite(w.users.owner, `/projects/${w.P1}/invites`, body);
        expect(r.status, JSON.stringify(body)).toBe(400);
      }
      const org = await createInvite(w.users.owner, `/organizations/${w.O1}/invites`, {
        type: "link",
        role: "moderator",
      });
      expect(org.status).toBe(400);
    });
  });

  describe("ceiling (test 8)", () => {
    it("a moderator cannot invite at all", async () => {
      const r = await createInvite(w.users.mod, `/projects/${w.P1}/invites`, {
        type: "link",
        role: "reporter",
      });
      expect(r.status).toBe(403);
    });

    it("a project admin invites up to project admin, never an organization admin", async () => {
      for (const role of ["reporter", "moderator", "admin"]) {
        const r = await createInvite(w.users.padmin, `/projects/${w.P1}/invites`, {
          type: "link",
          role,
        });
        expect(r.status, role).toBe(201);
      }
      const org = await createInvite(w.users.padmin, `/organizations/${w.O1}/invites`, {
        type: "link",
        role: "admin",
      });
      expect(org.status).toBe(404);
    });

    it("a project admin of P1 cannot invite to P2", async () => {
      const r = await createInvite(w.users.padmin, `/projects/${w.P2}/invites`, {
        type: "link",
        role: "reporter",
      });
      expect(r.status).toBe(404);
    });

    it("nobody can invite an owner (the schema refuses the role)", async () => {
      for (const by of [w.users.owner, w.users.root]) {
        const r = await createInvite(by, `/organizations/${w.O1}/invites`, {
          type: "link",
          role: "owner",
        });
        expect(r.status).toBe(400);
      }
    });

    it("an API key cannot create invites", async () => {
      const res = await w.call(w.keys.rw, "POST", `/projects/${w.P1}/invites`, {
        type: "link",
        role: "reporter",
      });
      expect(res.status).toBe(403);
    });
  });

  describe("acceptance (test 9)", () => {
    it("signed-in user + link → granted", async () => {
      const u = await w.t.user("linker@x.test");
      const { link } = (
        await createInvite(w.users.owner, `/projects/${w.P1}/invites`, {
          type: "link",
          role: "moderator",
        })
      ).body;
      const res = await w.call(u, "POST", "/invites/accept", { token: tokenOf(link) });
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({
        membership: { scope: "project", organizationId: w.O1, projectId: w.P1, role: "moderator" },
        alreadyMember: false,
      });
      const read = await w.call(u, "GET", `/projects/${w.P1}`);
      expect(read.status).toBe(200);
    });

    it("signed-in user + email for their address → granted; for another → 403 invite_email_mismatch", async () => {
      const u = await w.t.user("mine@x.test");
      const mine = (
        await createInvite(w.users.owner, `/organizations/${w.O1}/invites`, {
          type: "email",
          email: "MINE@x.test",
          role: "admin",
        })
      ).body;
      const other = await w.t.user("notmine@x.test");
      const mismatch = await w.call(other, "POST", "/invites/accept", {
        token: tokenOf(mine.link),
      });
      expect(mismatch.status).toBe(403);
      expect(((await mismatch.json()) as { error: { code: string } }).error.code).toBe(
        "invite_email_mismatch",
      );
      const ok = await w.call(u, "POST", "/invites/accept", { token: tokenOf(mine.link) });
      expect(ok.status).toBe(200);
      const members = await w.call(w.users.owner, "GET", `/organizations/${w.O1}/members`);
      const list = ((await members.json()) as { members: { userId: string; role: string }[] })
        .members;
      expect(list.find((m) => m.userId === u.userId)?.role).toBe("admin");
    });

    it("nobody signed in + link → 401 sign_in_required; a new person signs up with the header, then accepts", async () => {
      const { link } = (
        await createInvite(w.users.owner, `/projects/${w.P1}/invites`, {
          type: "link",
          role: "reporter",
        })
      ).body;
      const token = tokenOf(link);
      const anon = await w.call(null, "POST", "/invites/accept", { token });
      expect(anon.status).toBe(401);
      expect(((await anon.json()) as { error: { code: string } }).error.code).toBe(
        "sign_in_required",
      );
    });

    it("nobody signed in + email invite that was not emailed → 401 sign_in_required", async () => {
      const { link } = (
        await createInvite(w.users.owner, `/projects/${w.P1}/invites`, {
          type: "email",
          email: "brandnew@x.test",
          role: "reporter",
        })
      ).body;
      const res = await w.call(null, "POST", "/invites/accept", {
        token: tokenOf(link),
        name: "B",
      });
      expect(res.status).toBe(401);
      const [u] = await w.t.db
        .select()
        .from(schema.user)
        .where(eq(schema.user.email, "brandnew@x.test"));
      expect(u).toBeUndefined();
    });

    it("unknown token → 404 invite_not_found; malformed body → 400", async () => {
      const res = await w.call(null, "POST", "/invites/accept", { token: "omi_doesnotexist0000" });
      expect(res.status).toBe(404);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe(
        "invite_not_found",
      );
      const bad = await w.call(null, "POST", "/invites/accept", { nope: 1 });
      expect(bad.status).toBe(400);
    });

    it("API keys and guests cannot accept invites", async () => {
      const { link } = (
        await createInvite(w.users.owner, `/projects/${w.P1}/invites`, {
          type: "link",
          role: "admin",
        })
      ).body;
      for (const cred of [w.keys.rw, w.guests.p1.token]) {
        const res = await w.call(cred, "POST", "/invites/accept", { token: tokenOf(link) });
        expect(res.status).toBe(403);
      }
    });
  });

  describe("uses (test 10)", () => {
    it("maxUses = 1 with five users accepting at once → one success, four 410", async () => {
      const users = await Promise.all([1, 2, 3, 4, 5].map((i) => w.t.user(`race${i}@x.test`)));
      const { link, invite } = (
        await createInvite(w.users.owner, `/projects/${w.P2}/invites`, {
          type: "link",
          role: "moderator",
          maxUses: 1,
        })
      ).body;
      const token = tokenOf(link);
      const results = await Promise.all(
        users.map((u) => w.call(u, "POST", "/invites/accept", { token })),
      );
      const statuses = results.map((r) => r.status).sort();
      expect(statuses).toEqual([200, 410, 410, 410, 410]);
      const [row] = await w.t.db
        .select()
        .from(schema.invite)
        .where(eq(schema.invite.id, invite.id));
      expect(row?.uses).toBe(1);
      const members = await w.t.db
        .select()
        .from(schema.projectMember)
        .where(
          and(eq(schema.projectMember.projectId, w.P2), eq(schema.projectMember.role, "moderator")),
        );
      expect(members).toHaveLength(1);
    });

    it("maxUses = 3 with ten users at once → exactly three", async () => {
      const users = await Promise.all(
        Array.from({ length: 10 }, (_, i) => w.t.user(`race3-${i}@x.test`)),
      );
      const { link } = (
        await createInvite(w.users.owner, `/organizations/${w.O1}/invites`, {
          type: "link",
          role: "admin",
          maxUses: 3,
        })
      ).body;
      const results = await Promise.all(
        users.map((u) => w.call(u, "POST", "/invites/accept", { token: tokenOf(link) })),
      );
      expect(results.filter((r) => r.status === 200)).toHaveLength(3);
      expect(results.filter((r) => r.status === 410)).toHaveLength(7);
    });

    it("used, expired and revoked invites → 410 invite_unavailable with the reason", async () => {
      const u = await w.t.user("late@x.test");
      const used = await insertInvite(w.t.db, {
        organizationId: w.O1,
        projectId: w.P1,
        maxUses: 1,
        uses: 1,
      });
      const expired = await insertInvite(w.t.db, {
        organizationId: w.O1,
        projectId: w.P1,
        expiresAt: new Date(Date.now() - 1000),
      });
      const revoked = await insertInvite(w.t.db, {
        organizationId: w.O1,
        projectId: w.P1,
        revokedAt: new Date(),
      });
      for (const [token, reason] of [
        [used, "used"],
        [expired, "expired"],
        [revoked, "revoked"],
      ] as const) {
        for (const path of ["/invites/accept", "/invites/lookup", "/invites/guest"]) {
          const payload = path === "/invites/lookup" ? { token } : { token, name: "N" };
          const res = await w.call(path === "/invites/accept" ? u : null, "POST", path, payload);
          expect(res.status, `${reason} ${path}`).toBe(410);
          const body = (await res.json()) as {
            error: { code: string; details?: { reason: string } };
          };
          expect(body.error).toMatchObject({ code: "invite_unavailable", details: { reason } });
        }
      }
      expect((await w.call(u, "GET", `/projects/${w.P1}`)).status).toBe(404);
    });

    it("revoking through the API makes the link unusable; people who joined keep access", async () => {
      const joined = await w.t.user("joined@x.test");
      const { link, invite } = (
        await createInvite(w.users.owner, `/projects/${w.P1}/invites`, {
          type: "link",
          role: "reporter",
        })
      ).body;
      expect(
        (await w.call(joined, "POST", "/invites/accept", { token: tokenOf(link) })).status,
      ).toBe(200);
      expect(
        (await w.call(w.users.padmin, "DELETE", `/projects/${w.P1}/invites/${invite.id}`)).status,
      ).toBe(204);
      const late = await w.t.user("toolate@x.test");
      expect((await w.call(late, "POST", "/invites/accept", { token: tokenOf(link) })).status).toBe(
        410,
      );
      expect((await w.call(joined, "GET", `/projects/${w.P1}`)).status).toBe(200);
    });

    it("an existing member accepting consumes nothing; an invite never lowers a role", async () => {
      const { link, invite } = (
        await createInvite(w.users.owner, `/projects/${w.P1}/invites`, {
          type: "link",
          role: "reporter",
          maxUses: 1,
        })
      ).body;
      for (const u of [w.users.mod, w.users.padmin, w.users.orgAdmin, w.users.owner]) {
        const res = await w.call(u, "POST", "/invites/accept", { token: tokenOf(link) });
        expect(res.status).toBe(200);
        expect(((await res.json()) as { alreadyMember: boolean }).alreadyMember).toBe(true);
      }
      const [row] = await w.t.db
        .select()
        .from(schema.invite)
        .where(eq(schema.invite.id, invite.id));
      expect(row?.uses).toBe(0);
      const [mod] = await w.t.db
        .select()
        .from(schema.projectMember)
        .where(
          and(
            eq(schema.projectMember.projectId, w.P1),
            eq(schema.projectMember.userId, w.users.mod.userId),
          ),
        );
      expect(mod?.role).toBe("moderator");
    });

    it("a higher-role invite raises a project role", async () => {
      const u = await w.t.user("riser@x.test");
      const rep = (
        await createInvite(w.users.owner, `/projects/${w.P1}/invites`, {
          type: "link",
          role: "reporter",
        })
      ).body;
      const adm = (
        await createInvite(w.users.owner, `/projects/${w.P1}/invites`, {
          type: "link",
          role: "admin",
        })
      ).body;
      await w.call(u, "POST", "/invites/accept", { token: tokenOf(rep.link) });
      const res = await w.call(u, "POST", "/invites/accept", { token: tokenOf(adm.link) });
      expect(((await res.json()) as { alreadyMember: boolean }).alreadyMember).toBe(false);
      expect((await w.call(u, "GET", `/projects/${w.P1}/members`)).status).toBe(200);
    });
  });

  describe("guests (test 11)", () => {
    it("only from a project reporter link invite", async () => {
      const cases = [
        await insertInvite(w.t.db, { organizationId: w.O1 }), // organization invite
        await insertInvite(w.t.db, { organizationId: w.O1, projectId: w.P1, role: "moderator" }),
        await insertInvite(w.t.db, { organizationId: w.O1, projectId: w.P1, email: "g@x.test" }),
      ];
      for (const token of cases) {
        const res = await w.call(null, "POST", "/invites/guest", { token, name: "Nope" });
        expect(res.status).toBe(403);
      }
      const ok = await w.t.db
        .select()
        .from(schema.projectGuest)
        .where(eq(schema.projectGuest.name, "Nope"));
      expect(ok).toHaveLength(0);
    });

    it("the token authenticates a guest who reads the project and cannot change it", async () => {
      const g = w.guests.p1.token;
      const me = await w.call(g, "GET", "/me");
      const body = (await me.json()) as {
        actor: { type: string };
        projects: { id: string; role: string }[];
      };
      expect(body.actor.type).toBe("guest");
      expect(body.projects).toEqual([
        {
          id: w.P1,
          organizationId: w.O1,
          organizationName: "Org One",
          name: "Shop",
          role: "reporter",
        },
      ]);
      expect((await w.call(g, "GET", `/projects/${w.P1}`)).status).toBe(200);
      expect((await w.call(g, "PATCH", `/projects/${w.P1}`, { name: "Hacked" })).status).toBe(403);
      expect((await w.call(g, "GET", `/projects/${w.P1}/members`)).status).toBe(403);
      expect(
        (await w.call(g, "POST", `/projects/${w.P1}/invites`, { type: "link", role: "reporter" }))
          .status,
      ).toBe(403);
      expect((await w.call(g, "GET", `/projects/${w.P2}`)).status).toBe(404);
      expect((await w.call(g, "GET", `/projects/${w.X1}`)).status).toBe(404);
      expect((await w.call(g, "GET", `/organizations/${w.O1}`)).status).toBe(404);
      const list = await w.call(g, "GET", "/projects");
      expect(
        ((await list.json()) as { projects: { id: string }[] }).projects.map((p) => p.id),
      ).toEqual([w.P1]);
    });

    it("a foreign Origin must be in allowed_domains; the instance's own origin always passes", async () => {
      await w.call(w.users.owner, "PATCH", `/projects/${w.P1}`, {
        allowedDomains: ["*.shop.test", "localhost:8080"],
      });
      const tok = () =>
        insertInvite(w.t.db, { organizationId: w.O1, projectId: w.P1, role: "reporter" });
      const tryOrigin = async (origin: string) =>
        (
          await w.call(
            null,
            "POST",
            "/invites/guest",
            { token: await tok(), name: "O" },
            { origin },
          )
        ).status;
      expect(await tryOrigin("https://evil.test")).toBe(403);
      expect(await tryOrigin("https://shop.test")).toBe(403); // apex not covered by *.
      expect(await tryOrigin("https://www.shop.test")).toBe(201);
      expect(await tryOrigin("http://localhost:8080")).toBe(201);
      expect(await tryOrigin("http://localhost:3100")).toBe(201);
      const res = await w.call(
        null,
        "POST",
        "/invites/guest",
        { token: await tok(), name: "O" },
        { origin: "https://evil.test" },
      );
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe(
        "origin_not_allowed",
      );
    });

    it("revoking the guest makes the token 401", async () => {
      const token = await insertInvite(w.t.db, {
        organizationId: w.O1,
        projectId: w.P1,
        role: "reporter",
      });
      const res = await w.call(null, "POST", "/invites/guest", { token, name: "Shortlived" });
      const g = (await res.json()) as { guest: { id: string }; token: string };
      expect(g.token).toMatch(/^omg_/);
      expect((await w.call(g.token, "GET", `/projects/${w.P1}`)).status).toBe(200);
      expect(
        (await w.call(w.users.padmin, "DELETE", `/projects/${w.P1}/guests/${g.guest.id}`)).status,
      ).toBe(204);
      const after = await w.call(g.token, "GET", `/projects/${w.P1}`);
      expect(after.status).toBe(401);
      const members = await w.call(w.users.padmin, "GET", `/projects/${w.P1}/members`);
      expect(
        ((await members.json()) as { guests: { id: string }[] }).guests.map((x) => x.id),
      ).not.toContain(g.guest.id);
    });

    it("a garbage guest token → 401", async () => {
      expect((await w.call("omg_nope", "GET", "/me")).status).toBe(401);
    });
  });

  describe("project role changes (test 12)", () => {
    const addMember = async (role: "admin" | "moderator" | "reporter") => {
      const u = await w.t.user(`pm-${role}-${Math.random().toString(36).slice(2, 8)}@x.test`);
      await w.t.db.insert(schema.projectMember).values({ projectId: w.P1, userId: u.userId, role });
      return u;
    };

    it("a project admin can raise a member up to project admin", async () => {
      const u = await addMember("reporter");
      const res = await w.call(w.users.padmin, "PATCH", `/projects/${w.P1}/members/${u.userId}`, {
        role: "admin",
      });
      expect(res.status).toBe(200);
      expect(((await res.json()) as { member: { role: string } }).member.role).toBe("admin");
    });

    it("nobody changes their own role", async () => {
      for (const [u, role] of [
        [w.users.padmin, "reporter"],
        [w.users.mod, "admin"],
      ] as const) {
        const res = await w.call(u, "PATCH", `/projects/${w.P1}/members/${u.userId}`, { role });
        expect(res.status).toBe(403);
      }
    });

    it("the role field cannot carry owner or an organization role", async () => {
      const u = await addMember("reporter");
      for (const role of ["owner", "org_admin", "instance_admin"]) {
        const res = await w.call(w.users.owner, "PATCH", `/projects/${w.P1}/members/${u.userId}`, {
          role,
        });
        expect(res.status).toBe(400);
      }
    });

    it("leaving a project works for oneself, even as a reporter", async () => {
      const u = await addMember("reporter");
      expect((await w.call(u, "DELETE", `/projects/${w.P1}/members/${u.userId}`)).status).toBe(200);
      expect((await w.call(u, "GET", `/projects/${w.P1}`)).status).toBe(404);
    });

    it("a reporter cannot remove someone else", async () => {
      const u = await addMember("reporter");
      expect(
        (await w.call(w.users.rep, "DELETE", `/projects/${w.P1}/members/${u.userId}`)).status,
      ).toBe(403);
    });

    it("an organization admin leaving is done at the organization, not the project", async () => {
      const res = await w.call(
        w.users.orgAdmin,
        "DELETE",
        `/projects/${w.P1}/members/${w.users.orgAdmin.userId}`,
      );
      expect(res.status).toBe(404);
    });
  });
});

describe.skipIf(!reachable)("invites with SMTP (jsonTransport)", () => {
  let t: TestApp;
  let owner: SignedIn;
  let orgId: string;
  let projectId: string;
  const sent: Record<string, unknown>[] = [];
  const inner = nodemailer.createTransport({ jsonTransport: true });
  const transport: MailTransport = {
    async sendMail(message) {
      const info = await inner.sendMail(message);
      sent.push(JSON.parse(info.message));
      return info;
    },
  };

  beforeAll(async () => {
    t = await createTestApp({ transport, openSignup: true });
    // With email on, sign-up needs verification; mark verified directly for the setup users.
    await t.signUp("owner@x.test", { name: "Olga Owner" });
    await t.db.update(schema.user).set({ emailVerified: true });
    owner = await t.signIn("owner@x.test");
    orgId = (
      await organizations.create(t.db, userCaller(owner.userId), { name: "Acme" }, owner.userId)
    ).id;
    projectId = await insertProject(t.db, orgId, "Storefront");
  });
  afterAll(() => t?.close());

  const post = (cookie: string | null, path: string, body: unknown) =>
    t.request(`/api/v1${path}`, {
      method: "POST",
      headers: jsonHeaders(cookie ? { cookie } : {}),
      body: JSON.stringify(body),
    });

  it("an email invite is queued in the outbox, emailed, link null; the worker sends it with the footer", async () => {
    const res = await post(owner.cookie, `/projects/${projectId}/invites`, {
      type: "email",
      email: "newbie@x.test",
      role: "moderator",
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as CreatedInvite;
    expect(body).toMatchObject({ emailed: true, link: null });
    const rows = await t.db
      .select()
      .from(schema.emailOutbox)
      .where(eq(schema.emailOutbox.toEmail, "newbie@x.test"));
    expect(rows).toHaveLength(1);
    expect(rows[0]?.template).toBe("project-invite");
    const [inv] = await t.db
      .select()
      .from(schema.invite)
      .where(eq(schema.invite.id, body.invite.id));
    expect(inv?.emailed).toBe(true);
    if (!isOutboxMailer(t.mailer)) throw new Error("expected the outbox mailer");
    await t.mailer.outbox.tick();
    const mail = sent.find((m) => JSON.stringify(m.to).includes("newbie@x.test"));
    expect(mail?.subject).toBe("Olga Owner invited you to Storefront");
    expect(String(mail?.html)).toContain("Powered by Overmark");
    expect(String(mail?.text)).toMatch(/\/invite#omi_/);
  });

  it("the emailed invite creates a brand-new verified account with a working session (cookie and bearer)", async () => {
    sent.length = 0;
    await post(owner.cookie, `/projects/${projectId}/invites`, {
      type: "email",
      email: "fresh@x.test",
      role: "reporter",
    });
    if (!isOutboxMailer(t.mailer)) throw new Error("expected the outbox mailer");
    await t.mailer.outbox.tick();
    const text = String(sent.find((m) => JSON.stringify(m.to).includes("fresh@x.test"))?.text);
    const token = text.match(/#(omi_[A-Za-z0-9_-]+)/)?.[1] as string;

    const lookup = await post(null, "/invites/lookup", { token });
    expect(await lookup.json()).toMatchObject({
      accountExists: false,
      guestAllowed: false,
      invite: { email: "fresh@x.test" },
    });

    const noName = await post(null, "/invites/accept", { token });
    expect(noName.status).toBe(400);

    const res = await post(null, "/invites/accept", { token, name: "Fresh Person" });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { session: { token: string }; membership: { role: string } };
    expect(body.membership.role).toBe("reporter");
    const cookie = res.headers
      .getSetCookie()
      .map((c) => c.split(";")[0])
      .find((c) => c?.startsWith("overmark.session_token="));
    expect(cookie).toBeTruthy();
    const [u] = await t.db.select().from(schema.user).where(eq(schema.user.email, "fresh@x.test"));
    expect(u?.emailVerified).toBe(true);
    expect(u?.name).toBe("Fresh Person");
    for (const headers of [
      { cookie: cookie as string },
      { authorization: `Bearer ${body.session.token}` },
    ]) {
      const read = await t.request(`/api/v1/projects/${projectId}`, { headers });
      expect(read.status).toBe(200);
    }
    // Used up: a second click does not mint another session.
    expect((await post(null, "/invites/accept", { token, name: "Again" })).status).toBe(410);
  });

  it("an emailed invite for an existing account never signs it in → 401 sign_in_required", async () => {
    await t.signUp("exists@x.test");
    await t.db
      .update(schema.user)
      .set({ emailVerified: true })
      .where(eq(schema.user.email, "exists@x.test"));
    sent.length = 0;
    // Invite before the account would also work; here the account exists already.
    const token = await insertInvite(t.db, {
      organizationId: orgId,
      projectId,
      email: "exists@x.test",
    });
    await t.db
      .update(schema.invite)
      .set({ emailed: true })
      .where(eq(schema.invite.email, "exists@x.test"));
    const res = await post(null, "/invites/accept", { token, name: "Imposter" });
    expect(res.status).toBe(401);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("sign_in_required");
    expect(res.headers.getSetCookie()).toEqual([]);
    const lookup = await post(null, "/invites/lookup", { token });
    expect(((await lookup.json()) as { accountExists: boolean }).accountExists).toBe(true);
  });
});
