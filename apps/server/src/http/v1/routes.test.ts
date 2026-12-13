import { schema } from "@overmark/db";
import { apiErrorSchema } from "@overmark/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPlans } from "../../plans";
import * as apiKeys from "../../services/api-keys";
import * as organizations from "../../services/organizations";
import { insertInvite, insertProject, userCaller } from "../../test/helpers";
import { type Credential, createWorld, joinGuest, type World } from "../../test/world";
import { databaseReachable } from "../../test-db";

// Every route of design §8.2 (test 3 and 4 of part C):
// - allowed for the lowest role that should pass;
// - refused for the role just below (403, or 404 when that role has no standing at all at the
//   route's level, e.g. a project admin on an organization route: can() answers not_found);
// - 401 for anonymous;
// - 404 for the owner of another organization, and for an API key of another organization;
// - every error body parses with apiErrorSchema (test 17).

const reachable = await databaseReachable();

type Who =
  | "anon"
  | "root"
  | "owner"
  | "orgAdmin"
  | "padmin"
  | "mod"
  | "rep"
  | "stranger"
  | "xowner"
  | "keyRW"
  | "keyX"
  | "guest";

interface Ctx {
  [key: string]: string;
}

interface RouteCase {
  method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
  /** Display path, as in the design. */
  route: string;
  path: (w: World, ctx: Ctx) => string;
  body?: (w: World, ctx: Ctx) => unknown;
  /** Fresh targets for routes that change or destroy something. Runs before each request. */
  setup?: (w: World) => Promise<Ctx>;
  allow: Who;
  allowStatus: number;
  /** The role just below, and what it gets. */
  deny?: [Who, 403 | 404];
  /** Status for a different organization's owner and key; null when the route is global. */
  cross?: 403 | 404 | null;
}

let counter = 0;
const unique = (prefix: string) => `${prefix}-${++counter}-${Date.now().toString(36)}`;

const fresh = {
  async org(w: World): Promise<Ctx> {
    const by = userCaller(w.users.owner.userId);
    const org = await organizations.create(
      w.t.db,
      by,
      { name: unique("Org") },
      w.users.owner.userId,
    );
    await organizations.addMember(w.t.db, org.id, w.users.orgAdmin.userId);
    return { orgId: org.id };
  },
  async orgMember(w: World): Promise<Ctx> {
    const u = await w.t.user(`${unique("m")}@x.test`);
    await organizations.addMember(w.t.db, w.O1, u.userId);
    return { userId: u.userId };
  },
  async orgInvite(w: World): Promise<Ctx> {
    const token = await insertInvite(w.t.db, { organizationId: w.O1 });
    return { inviteId: await idOfInvite(w, token) };
  },
  async projectInvite(w: World): Promise<Ctx> {
    const token = await insertInvite(w.t.db, { organizationId: w.O1, projectId: w.P1 });
    return { inviteId: await idOfInvite(w, token) };
  },
  async key(w: World): Promise<Ctx> {
    const deps = { db: w.t.db, auth: w.t.auth, plans: createPlans(w.t.config) };
    const k = await apiKeys.create(deps, userCaller(w.users.owner.userId), w.O1, { name: "tmp" });
    return { keyId: k.apiKey.id };
  },
  async project(w: World): Promise<Ctx> {
    return { projectId: await insertProject(w.t.db, w.O1, unique("P")) };
  },
  async projectMember(w: World): Promise<Ctx> {
    const u = await w.t.user(`${unique("pm")}@x.test`);
    await w.t.db
      .insert(schema.projectMember)
      .values({ projectId: w.P1, userId: u.userId, role: "reporter" });
    return { userId: u.userId };
  },
  async guest(w: World): Promise<Ctx> {
    return { guestId: (await joinGuest(w, w.P1, w.O1, "Temp")).id };
  },
};

async function idOfInvite(w: World, token: string): Promise<string> {
  const { hashToken } = await import("../../tokens");
  const { eq } = await import("drizzle-orm");
  const [row] = await w.t.db
    .select({ id: schema.invite.id })
    .from(schema.invite)
    .where(eq(schema.invite.tokenHash, hashToken(token)));
  if (!row) throw new Error("no invite");
  return row.id;
}

const ROUTES: RouteCase[] = [
  // Instance
  { method: "GET", route: "/me", path: () => "/me", allow: "guest", allowStatus: 200, cross: null },
  { method: "GET", route: "/instance/settings", path: () => "/instance/settings", allow: "root", allowStatus: 200, deny: ["owner", 403], cross: 403 },
  { method: "PATCH", route: "/instance/settings", path: () => "/instance/settings", body: () => ({ signup: "open" }), allow: "root", allowStatus: 200, deny: ["owner", 403], cross: 403 },
  // The allowed transfer is tested on its own (it would demote `root` for later cases).
  { method: "POST", route: "/instance/transfer", path: () => "/instance/transfer", body: (w) => ({ userId: w.users.owner.userId }), allow: "owner", allowStatus: 403, cross: 403 },
  { method: "GET", route: "/instance/organizations", path: () => "/instance/organizations", allow: "root", allowStatus: 200, deny: ["owner", 403], cross: 403 },
  { method: "GET", route: "/instance/audit", path: () => "/instance/audit", allow: "root", allowStatus: 200, deny: ["owner", 403], cross: 403 },
  // Organizations
  { method: "GET", route: "/organizations", path: () => "/organizations", allow: "stranger", allowStatus: 200, deny: ["keyRW", 403], cross: null },
  { method: "POST", route: "/organizations", path: () => "/organizations", body: () => ({ name: unique("New") }), allow: "root", allowStatus: 201, deny: ["owner", 403], cross: 403 },
  { method: "GET", route: "/organizations/:orgId", path: (w) => `/organizations/${w.O1}`, allow: "orgAdmin", allowStatus: 200, deny: ["padmin", 404] },
  { method: "PATCH", route: "/organizations/:orgId", path: (w) => `/organizations/${w.O1}`, body: () => ({ name: "Org One" }), allow: "orgAdmin", allowStatus: 200, deny: ["padmin", 404] },
  { method: "DELETE", route: "/organizations/:orgId", setup: fresh.org, path: (_, c) => `/organizations/${c.orgId}`, allow: "owner", allowStatus: 204, deny: ["orgAdmin", 403] },
  { method: "POST", route: "/organizations/:orgId/transfer", setup: fresh.org, path: (_, c) => `/organizations/${c.orgId}/transfer`, body: (w) => ({ userId: w.users.orgAdmin.userId }), allow: "owner", allowStatus: 200, deny: ["orgAdmin", 403] },
  { method: "GET", route: "/organizations/:orgId/members", path: (w) => `/organizations/${w.O1}/members`, allow: "orgAdmin", allowStatus: 200, deny: ["padmin", 404] },
  { method: "DELETE", route: "/organizations/:orgId/members/:userId", setup: fresh.orgMember, path: (w, c) => `/organizations/${w.O1}/members/${c.userId}`, allow: "orgAdmin", allowStatus: 200, deny: ["padmin", 404] },
  { method: "GET", route: "/organizations/:orgId/invites", path: (w) => `/organizations/${w.O1}/invites`, allow: "orgAdmin", allowStatus: 200, deny: ["padmin", 404] },
  { method: "POST", route: "/organizations/:orgId/invites", path: (w) => `/organizations/${w.O1}/invites`, body: () => ({ type: "link", role: "admin" }), allow: "orgAdmin", allowStatus: 201, deny: ["padmin", 404] },
  { method: "DELETE", route: "/organizations/:orgId/invites/:inviteId", setup: fresh.orgInvite, path: (w, c) => `/organizations/${w.O1}/invites/${c.inviteId}`, allow: "orgAdmin", allowStatus: 204, deny: ["padmin", 404] },
  { method: "GET", route: "/organizations/:orgId/api-keys", path: (w) => `/organizations/${w.O1}/api-keys`, allow: "orgAdmin", allowStatus: 200, deny: ["padmin", 404] },
  { method: "POST", route: "/organizations/:orgId/api-keys", path: (w) => `/organizations/${w.O1}/api-keys`, body: () => ({ name: "ci" }), allow: "orgAdmin", allowStatus: 201, deny: ["padmin", 404] },
  { method: "DELETE", route: "/organizations/:orgId/api-keys/:keyId", setup: fresh.key, path: (w, c) => `/organizations/${w.O1}/api-keys/${c.keyId}`, allow: "orgAdmin", allowStatus: 204, deny: ["padmin", 404] },
  { method: "GET", route: "/organizations/:orgId/branding", path: (w) => `/organizations/${w.O1}/branding`, allow: "orgAdmin", allowStatus: 200, deny: ["padmin", 404] },
  { method: "PUT", route: "/organizations/:orgId/branding", path: (w) => `/organizations/${w.O1}/branding`, body: () => ({ color: "#112233" }), allow: "orgAdmin", allowStatus: 200, deny: ["padmin", 404] },
  { method: "GET", route: "/organizations/:orgId/audit", path: (w) => `/organizations/${w.O1}/audit`, allow: "orgAdmin", allowStatus: 200, deny: ["padmin", 404] },
  { method: "POST", route: "/organizations/:orgId/projects", path: (w) => `/organizations/${w.O1}/projects`, body: () => ({ name: unique("Site") }), allow: "orgAdmin", allowStatus: 201, deny: ["padmin", 404] },
  // Projects
  { method: "GET", route: "/projects", path: () => "/projects", allow: "guest", allowStatus: 200, cross: null },
  { method: "GET", route: "/projects/:projectId", path: (w) => `/projects/${w.P1}`, allow: "rep", allowStatus: 200, deny: ["stranger", 404] },
  { method: "PATCH", route: "/projects/:projectId", path: (w) => `/projects/${w.P1}`, body: () => ({ name: "Shop" }), allow: "padmin", allowStatus: 200, deny: ["mod", 403] },
  { method: "DELETE", route: "/projects/:projectId", setup: fresh.project, path: (_, c) => `/projects/${c.projectId}`, allow: "orgAdmin", allowStatus: 204, deny: ["padmin", 404] },
  { method: "GET", route: "/projects/:projectId/branding", path: (w) => `/projects/${w.P1}/branding`, allow: "orgAdmin", allowStatus: 200, deny: ["padmin", 403] },
  { method: "PUT", route: "/projects/:projectId/branding", path: (w) => `/projects/${w.P1}/branding`, body: () => ({ color: "#445566" }), allow: "orgAdmin", allowStatus: 200, deny: ["padmin", 403] },
  { method: "GET", route: "/projects/:projectId/members", path: (w) => `/projects/${w.P1}/members`, allow: "padmin", allowStatus: 200, deny: ["mod", 403] },
  { method: "PATCH", route: "/projects/:projectId/members/:userId", setup: fresh.projectMember, path: (w, c) => `/projects/${w.P1}/members/${c.userId}`, body: () => ({ role: "moderator" }), allow: "padmin", allowStatus: 200, deny: ["mod", 403] },
  { method: "DELETE", route: "/projects/:projectId/members/:userId", setup: fresh.projectMember, path: (w, c) => `/projects/${w.P1}/members/${c.userId}`, allow: "padmin", allowStatus: 200, deny: ["mod", 403] },
  { method: "DELETE", route: "/projects/:projectId/guests/:guestId", setup: fresh.guest, path: (w, c) => `/projects/${w.P1}/guests/${c.guestId}`, allow: "padmin", allowStatus: 204, deny: ["mod", 403] },
  { method: "GET", route: "/projects/:projectId/invites", path: (w) => `/projects/${w.P1}/invites`, allow: "padmin", allowStatus: 200, deny: ["mod", 403] },
  { method: "POST", route: "/projects/:projectId/invites", path: (w) => `/projects/${w.P1}/invites`, body: () => ({ type: "link", role: "reporter" }), allow: "padmin", allowStatus: 201, deny: ["mod", 403] },
  { method: "DELETE", route: "/projects/:projectId/invites/:inviteId", setup: fresh.projectInvite, path: (w, c) => `/projects/${w.P1}/invites/${c.inviteId}`, allow: "padmin", allowStatus: 204, deny: ["mod", 403] },
]; // biome-ignore format: one route per line

describe.skipIf(!reachable)("/api/v1 routes", () => {
  let w: World;
  beforeAll(async () => {
    w = await createWorld();
  }, 60_000);
  afterAll(() => w?.t.close());

  const cred = (who: Who): Credential | string | null => {
    switch (who) {
      case "anon":
        return null;
      case "keyRW":
        return w.keys.rw;
      case "keyX":
        return w.keys.x;
      case "guest":
        return w.guests.p1.token;
      default:
        return { kind: "cookie", value: w.users[who].cookie };
    }
  };

  async function send(rc: RouteCase, who: Who) {
    const ctx = rc.setup ? await rc.setup(w) : {};
    const res = await w.call(cred(who), rc.method, rc.path(w, ctx), rc.body?.(w, ctx));
    const text = await res.text();
    if (res.status >= 400) {
      // Test 17: every error body has the shared shape.
      expect(apiErrorSchema.safeParse(JSON.parse(text)).success, text).toBe(true);
    }
    return { status: res.status, text };
  }

  describe.each(ROUTES)("$method $route", (rc) => {
    it(`allows ${rc.allow} (${rc.allowStatus})`, async () => {
      const r = await send(rc, rc.allow);
      expect(r.status, r.text).toBe(rc.allowStatus);
    });

    if (rc.deny) {
      const [who, status] = rc.deny;
      it(`refuses ${who} (${status})`, async () => {
        const r = await send(rc, who);
        expect(r.status, r.text).toBe(status);
      });
    }

    it("refuses anonymous (401)", async () => {
      const r = await send(rc, "anon");
      expect(r.status, r.text).toBe(401);
    });

    const cross = rc.cross === undefined ? 404 : rc.cross;
    if (cross !== null) {
      it(`refuses another organization's owner and key (${cross}${cross === 404 ? "" : "/404"})`, async () => {
        const owner = await send(rc, "xowner");
        expect(owner.status, owner.text).toBe(cross);
        const key = await send(rc, "keyX");
        // Keys are refused instance and organization actions outright (403); on a project of
        // another organization the row is invisible (404).
        expect([403, 404], key.text).toContain(key.status);
        if (rc.route.startsWith("/projects/")) expect(key.status).toBe(404);
      });
    }
  });

  it("covers every route of design §8.2 except the public ones", () => {
    const covered = new Set(ROUTES.map((r) => `${r.method} ${r.route}`));
    expect(covered.size).toBe(ROUTES.length);
    expect(covered.size).toBe(37);
  });

  describe("public routes", () => {
    it("GET /instance needs nobody", async () => {
      const res = await w.call(null, "GET", "/instance");
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ emailEnabled: false, setupRequired: false });
    });
  });

  describe("nested ids under the wrong parent → 404, even for the owner", () => {
    const cases: [string, (w: World) => string][] = [
      ["org invite of O2 under O1", (w) => `/organizations/${w.O1}/invites/${w.invites.o2}`],
      ["project invite of P1 under O1's own invites", (w) => `/organizations/${w.O1}/invites/${w.invites.p1}`],
      ["invite of P2 under P1", (w) => `/projects/${w.P1}/invites/${w.invites.p2}`],
      ["invite of X1 under P1", (w) => `/projects/${w.P1}/invites/${w.invites.x1}`],
      ["org invite under P1", (w) => `/projects/${w.P1}/invites/${w.invites.o1}`],
      ["API key of O2 under O1", (w) => `/organizations/${w.O1}/api-keys/${w.keyIds.x}`],
      ["member of O2 under O1", (w) => `/organizations/${w.O1}/members/${w.users.xowner.userId}`],
      ["member of P2 under P1", (w) => `/projects/${w.P1}/members/${w.users.rep2.userId}`],
      ["guest of P2 under P1", (w) => `/projects/${w.P1}/guests/${w.guests.p2.id}`],
      ["guest of X1 under P1", (w) => `/projects/${w.P1}/guests/${w.guests.x1.id}`],
    ]; // biome-ignore format: one case per line
    it.each(cases)("%s", async (_, path) => {
      const res = await w.call(w.users.owner, "DELETE", path(w));
      expect(res.status, await res.text()).toBe(404);
    });

    it("PATCH a member of another project → 404", async () => {
      const res = await w.call(
        w.users.owner,
        "PATCH",
        `/projects/${w.P1}/members/${w.users.rep2.userId}`,
        {
          role: "reporter",
        },
      );
      expect(res.status).toBe(404);
    });

    it("the rows survived", async () => {
      const keys = await w.call(w.users.xowner, "GET", `/organizations/${w.O2}/api-keys`);
      expect(
        ((await keys.json()) as { apiKeys: { id: string }[] }).apiKeys.map((k) => k.id),
      ).toContain(w.keyIds.x);
      const guests = await w.call(w.users.owner, "GET", `/projects/${w.P2}/members`);
      const body = (await guests.json()) as {
        members: { userId: string }[];
        guests: { id: string }[];
      };
      expect(body.members.map((m) => m.userId)).toContain(w.users.rep2.userId);
      expect(body.guests.map((g) => g.id)).toContain(w.guests.p2.id);
    });
  });

  describe("the other organization's owner sees nothing of O1", () => {
    it("project list and /me contain nothing of O1", async () => {
      const res = await w.call(w.users.xowner, "GET", "/projects");
      const ids = ((await res.json()) as { projects: { id: string }[] }).projects.map((p) => p.id);
      expect(ids).toEqual([w.X1]);
      const filtered = await w.call(w.users.xowner, "GET", `/projects?organizationId=${w.O1}`);
      expect(((await filtered.json()) as { projects: unknown[] }).projects).toEqual([]);
    });
  });
});
