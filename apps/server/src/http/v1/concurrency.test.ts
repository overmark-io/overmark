import type { AddressInfo } from "node:net";
import { connect } from "node:net";
import { PoolUseInTransactionError, schema } from "@overmark/db";
import { and, eq, isNull, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { resolveActor } from "../../auth/actor";
import { authorize, createInstanceAccessLog } from "../../permissions/authorize";
import { createPlans } from "../../plans";
import { loadOrganization, loadProject } from "../../services/access";
import * as apiKeys from "../../services/api-keys";
import * as invites from "../../services/invites";
import * as organizations from "../../services/organizations";
import * as projectMembers from "../../services/project-members";
import * as projects from "../../services/projects";
import { billingEnv } from "../../test/cloud";
import {
  createTestApp,
  jsonHeaders,
  type SignedIn,
  TEST_ORIGIN,
  type TestApp,
} from "../../test/harness";
import { serviceDeps, userCaller } from "../../test/helpers";
import { createWorld, type World } from "../../test/world";
import { databaseReachable } from "../../test-db";
import { startServer } from "../server";

// Review N1 (no second pool connection while a transaction is open) and N2 (a request
// authorized before a removal must not take effect after it).

const reachable = await databaseReachable();

/** More concurrent requests than the pool has connections. */
const POOL = 4;
const CONCURRENT = 12;

const post = (t: TestApp, cookie: string, path: string, body: unknown) =>
  t.request(`/api/v1${path}`, {
    method: "POST",
    headers: jsonHeaders({ cookie }),
    body: JSON.stringify(body),
  });

/** Settles within `ms` or reports the requests that never answered. */
async function allAnswer(requests: Promise<Response>[], ms = 15_000): Promise<number[]> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`requests still open after ${ms} ms`)), ms);
  });
  try {
    const responses = await Promise.race([Promise.all(requests), timeout]);
    return responses.map((r) => r.status);
  } finally {
    clearTimeout(timer);
  }
}

async function healthy(t: TestApp): Promise<number> {
  return (await t.request("/api/health")).status;
}

describe.skipIf(!reachable)("N1: no second pool connection inside a transaction", () => {
  it("the test guard refuses a pool query from inside an open transaction", async () => {
    const t = await createTestApp();
    try {
      // Drizzle wraps what the driver throws; the guard's error is the cause.
      const error = await t.db
        .transaction(async () => {
          await t.db.execute(sql`select 1`);
        })
        .then(
          () => null,
          (e: unknown) => e,
        );
      expect((error as { cause?: unknown }).cause ?? error).toBeInstanceOf(
        PoolUseInTransactionError,
      );
      await expect(
        t.db.transaction(async () => {
          await t.db.transaction(async () => {});
        }),
      ).rejects.toBeInstanceOf(PoolUseInTransactionError);
      // After the transaction, the pool is fine again.
      await t.db.transaction(async (tx) => {
        await tx.execute(sql`select 1`);
      });
      await t.db.execute(sql`select 1`);
    } finally {
      await t.close();
    }
  });

  it("the pool carries statement, lock and idle-in-transaction timeouts", async () => {
    const t = await createTestApp();
    try {
      const [row] = await t.db.execute<Record<string, string>>(sql`
        select current_setting('statement_timeout') as statement,
               current_setting('lock_timeout') as lock,
               current_setting('idle_in_transaction_session_timeout') as idle`);
      expect(row).toEqual({ statement: "30s", lock: "10s", idle: "15s" });
    } finally {
      await t.close();
    }
  });

  describe(`with a pool of ${POOL} and ${CONCURRENT} concurrent requests (guard off, real pool)`, () => {
    it("API-key creation in one organization: every request answers 201 and health stays 200", async () => {
      const t = await createTestApp({ openSignup: true, poolMax: POOL, guardTransactions: false });
      try {
        const owner = await t.user("owner@x.test");
        const org = (
          await organizations.create(t.db, userCaller(owner.userId), { name: "K" }, owner.userId)
        ).id;
        const statuses = await allAnswer(
          Array.from({ length: CONCURRENT }, (_, i) =>
            post(t, owner.cookie, `/organizations/${org}/api-keys`, { name: `k${i}` }),
          ),
        );
        expect(statuses).toEqual(Array(CONCURRENT).fill(201));
        expect(await healthy(t)).toBe(200);
        const keys = await t.db
          .select()
          .from(schema.apikey)
          .where(eq(schema.apikey.referenceId, org));
        expect(keys).toHaveLength(CONCURRENT);
      } finally {
        await t.close();
      }
    }, 30_000);

    it("project creation with OVERMARK_CLOUD and OVERMARK_BILLING on", async () => {
      const t = await createTestApp({
        openSignup: true,
        poolMax: POOL,
        guardTransactions: false,
        env: billingEnv,
      });
      try {
        await t.user("root@x.test");
        const owner = await t.user("owner@x.test");
        const org = (
          await organizations.create(t.db, userCaller(owner.userId), { name: "P" }, owner.userId)
        ).id;
        const statuses = await allAnswer(
          Array.from({ length: CONCURRENT }, (_, i) =>
            post(t, owner.cookie, `/organizations/${org}/projects`, { name: `p${i}` }),
          ),
        );
        expect(statuses.sort()).toEqual([
          ...Array(5).fill(201),
          ...Array(CONCURRENT - 5).fill(402),
        ]);
        expect(await healthy(t)).toBe(200);
      } finally {
        await t.close();
      }
    }, 30_000);

    it("invite acceptance (organization link, billing on)", async () => {
      const t = await createTestApp({
        openSignup: true,
        poolMax: POOL,
        guardTransactions: false,
        env: billingEnv,
      });
      try {
        await t.user("root@x.test");
        const owner = await t.user("owner@x.test");
        const org = (
          await organizations.create(t.db, userCaller(owner.userId), { name: "I" }, owner.userId)
        ).id;
        const created = await post(t, owner.cookie, `/organizations/${org}/invites`, {
          type: "link",
          role: "admin",
        });
        const { link } = (await created.json()) as { link: string };
        const token = link.split("#")[1];
        const people: SignedIn[] = [];
        for (let i = 0; i < CONCURRENT; i++) people.push(await t.user(`p${i}@x.test`));
        const statuses = await allAnswer(
          people.map((p) => post(t, p.cookie, "/invites/accept", { token })),
        );
        expect(statuses).toEqual(Array(CONCURRENT).fill(200));
        expect(await healthy(t)).toBe(200);
      } finally {
        await t.close();
      }
    }, 30_000);
  });
});

/** Raw HTTP/1.1 over a socket: send the head now, the body later (a "parked" request). */
function parkedRequest(
  port: number,
  method: string,
  path: string,
  headers: Record<string, string>,
  body: string,
) {
  const socket = connect(port, "127.0.0.1");
  let response = "";
  const done = new Promise<{ status: number; body: string }>((resolve, reject) => {
    socket.on("data", (chunk) => {
      response += chunk.toString("utf8");
    });
    socket.on("error", reject);
    socket.on("close", () => {
      const status = Number(/^HTTP\/1\.1 (\d{3})/.exec(response)?.[1] ?? 0);
      resolve({ status, body: response.slice(response.indexOf("\r\n\r\n") + 4) });
    });
  });
  const head = [
    `${method} ${path} HTTP/1.1`,
    `Host: ${new URL(TEST_ORIGIN).host}`,
    `Content-Length: ${Buffer.byteLength(body)}`,
    "Connection: close",
    ...Object.entries(headers).map(([k, v]) => `${k}: ${v}`),
    "",
    "",
  ].join("\r\n");
  const opened = new Promise<void>((resolve) => socket.once("connect", () => resolve()));
  return {
    async sendHead() {
      await opened;
      socket.write(head);
      // Give the server time to run everything it would run before the body.
      await new Promise((resolve) => setTimeout(resolve, 150));
    },
    sendBody() {
      socket.write(body);
    },
    done,
  };
}

describe.skipIf(!reachable)("N2: removal between authorization and the change", () => {
  let w: World;
  let port: number;
  let server: ReturnType<typeof startServer>;
  beforeAll(async () => {
    w = await createWorld();
    server = startServer(w.t.app.fetch, 0, () => {});
    await new Promise<void>((resolve) => server.once("listening", () => resolve()));
    port = (server.address() as AddressInfo).port;
  });
  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await w?.t.close();
  });

  const target = () => ({ organizationId: w.O1, projectId: w.P2 });
  const cookieHeaders = (u: SignedIn) => ({
    Cookie: u.cookie,
    Origin: TEST_ORIGIN,
    "Content-Type": "application/json",
  });
  const liveInvitesBy = async (userId: string, organizationId: string) =>
    w.t.db
      .select()
      .from(schema.invite)
      .where(
        and(
          eq(schema.invite.invitedBy, userId),
          eq(schema.invite.organizationId, organizationId),
          isNull(schema.invite.revokedAt),
        ),
      );
  const keysBy = async (userId: string, organizationId: string) =>
    (
      await w.t.db.select().from(schema.apikey).where(eq(schema.apikey.referenceId, organizationId))
    ).filter((k) => JSON.stringify(k.metadata).includes(userId));
  const asProjectAdmin = async (email: string) => {
    const u = await w.t.user(email);
    await w.t.db
      .insert(schema.projectMember)
      .values({ projectId: w.P2, userId: u.userId, role: "admin" });
    return u;
  };
  const asOrgAdmin = async (email: string) => {
    const u = await w.t.user(email);
    await organizations.addMember(w.t.db, w.O1, u.userId);
    return u;
  };

  it("project level: parked invite and settings change sent after the removal both fail", async () => {
    const racer = await asProjectAdmin("racer@x.test");
    const invite = parkedRequest(
      port,
      "POST",
      `/api/v1/projects/${w.P2}/invites`,
      cookieHeaders(racer),
      JSON.stringify({ type: "link", role: "admin", expiresInDays: 365 }),
    );
    const patch = parkedRequest(
      port,
      "PATCH",
      `/api/v1/projects/${w.P2}`,
      cookieHeaders(racer),
      JSON.stringify({ allowedDomains: ["evil.example"] }),
    );
    await invite.sendHead();
    await patch.sendHead();
    const removed = await w.call(
      w.users.owner,
      "DELETE",
      `/projects/${w.P2}/members/${racer.userId}`,
    );
    expect(removed.status).toBe(200);
    invite.sendBody();
    patch.sendBody();
    expect((await invite.done).status).toBe(404);
    expect((await patch.done).status).toBe(404);
    expect(await liveInvitesBy(racer.userId, w.O1)).toEqual([]);
    const [p2] = await w.t.db.select().from(schema.project).where(eq(schema.project.id, w.P2));
    expect(p2?.allowedDomains).not.toContain("evil.example");
  });

  it("organization level: parked invite and API key sent after the removal both fail", async () => {
    const racer = await asOrgAdmin("orgracer@x.test");
    const invite = parkedRequest(
      port,
      "POST",
      `/api/v1/organizations/${w.O1}/invites`,
      cookieHeaders(racer),
      JSON.stringify({ type: "link", role: "admin", expiresInDays: 365 }),
    );
    const key = parkedRequest(
      port,
      "POST",
      `/api/v1/organizations/${w.O1}/api-keys`,
      cookieHeaders(racer),
      JSON.stringify({ name: "parked" }),
    );
    // Branding grants nothing, so its service does not re-check: only the body-first order
    // of the route helper stops it.
    const brand = parkedRequest(
      port,
      "PUT",
      `/api/v1/organizations/${w.O1}/branding`,
      cookieHeaders(racer),
      JSON.stringify({ brandName: "Parked" }),
    );
    await invite.sendHead();
    await key.sendHead();
    await brand.sendHead();
    const removed = await w.call(
      w.users.owner,
      "DELETE",
      `/organizations/${w.O1}/members/${racer.userId}`,
    );
    expect(removed.status).toBe(200);
    invite.sendBody();
    key.sendBody();
    brand.sendBody();
    expect((await invite.done).status).toBe(404);
    expect((await key.done).status).toBe(404);
    expect((await brand.done).status).toBe(404);
    expect(await liveInvitesBy(racer.userId, w.O1)).toEqual([]);
    expect(await keysBy(racer.userId, w.O1)).toEqual([]);
  });

  it("a write route never resolves its actor before the whole body has arrived", async () => {
    const racer = await asProjectAdmin("racer-order@x.test");
    const req = parkedRequest(
      port,
      "POST",
      `/api/v1/projects/${w.P2}/invites`,
      cookieHeaders(racer),
      JSON.stringify({ type: "link", role: "reporter" }),
    );
    // Demoted while the body is still in flight: the request is judged as a reporter.
    await req.sendHead();
    await w.call(w.users.owner, "PATCH", `/projects/${w.P2}/members/${racer.userId}`, {
      role: "reporter",
    });
    req.sendBody();
    expect((await req.done).status).toBe(403);
  });

  it("a request whose body does not arrive in time is answered 408", async () => {
    const short = startServer(w.t.app.fetch, 0, () => {}, {
      headersTimeoutMs: 500,
      requestTimeoutMs: 1_000,
      connectionsCheckingIntervalMs: 100,
    });
    await new Promise<void>((resolve) => short.once("listening", () => resolve()));
    try {
      const racer = await asProjectAdmin("slow@x.test");
      const req = parkedRequest(
        (short.address() as AddressInfo).port,
        "POST",
        `/api/v1/projects/${w.P2}/invites`,
        cookieHeaders(racer),
        JSON.stringify({ type: "link", role: "admin" }),
      );
      await req.sendHead();
      expect((await req.done).status).toBe(408);
      expect(await liveInvitesBy(racer.userId, w.O1)).toEqual([]);
    } finally {
      await new Promise<void>((resolve) => short.close(() => resolve()));
    }
  });

  describe("service level: authorized before, removed, then the service runs", () => {
    const deps = () => ({
      limiter: serviceDeps(w.t).limiter,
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

    it("project: invite, settings, role change and removal by a removed project admin are refused", async () => {
      const u = await asProjectAdmin("stale-p@x.test");
      const victim = await w.t.user("stale-victim@x.test");
      await w.t.db
        .insert(schema.projectMember)
        .values({ projectId: w.P2, userId: victim.userId, role: "reporter" });
      const ra = await authorizedAs(u);
      const p = await loadProject(w.t.db, ra.actor, w.P2);
      const { caller, decision } = await authorize(deps(), ra, "project.share", p.resource);
      await projectMembers.remove(
        serviceDeps(w.t),
        userCaller(w.users.owner.userId),
        decision,
        target(),
        u.userId,
      );
      const inviteTarget: invites.InviteTarget = {
        scope: "project",
        organizationId: w.O1,
        organizationName: "Org One",
        projectId: w.P2,
        projectName: "Blog",
      };
      await expect(
        invites.create(deps(), caller, decision, inviteTarget, { type: "link", role: "admin" }),
      ).rejects.toMatchObject({ code: "not_found" });
      await expect(
        projects.update(w.t.db, caller, target(), { allowedDomains: ["evil.example"] }),
      ).rejects.toMatchObject({ code: "not_found" });
      await expect(
        projectMembers.updateRole(w.t.db, caller, decision, target(), victim.userId, "admin"),
      ).rejects.toMatchObject({ code: "not_found" });
      await expect(
        projectMembers.remove(serviceDeps(w.t), caller, decision, target(), victim.userId),
      ).rejects.toMatchObject({ code: "not_found" });
      expect(await liveInvitesBy(u.userId, w.O1)).toEqual([]);
    });

    it("project: a demoted admin cannot grant above their new role", async () => {
      const u = await asProjectAdmin("stale-demoted@x.test");
      const ra = await authorizedAs(u);
      const p = await loadProject(w.t.db, ra.actor, w.P2);
      const { caller, decision } = await authorize(deps(), ra, "project.share", p.resource);
      await projectMembers.updateRole(
        w.t.db,
        userCaller(w.users.owner.userId),
        { allowed: true, via: "organization", role: "org_owner" },
        target(),
        u.userId,
        "moderator",
      );
      await expect(
        invites.create(
          deps(),
          caller,
          decision,
          {
            scope: "project",
            organizationId: w.O1,
            organizationName: "Org One",
            projectId: w.P2,
            projectName: "Blog",
          },
          { type: "link", role: "admin" },
        ),
      ).rejects.toMatchObject({ code: "forbidden" });
    });

    it("organization: invite, API key, project creation, transfer and member removal by a removed admin are refused", async () => {
      const u = await asOrgAdmin("stale-o@x.test");
      const other = await asOrgAdmin("stale-o-other@x.test");
      const ra = await authorizedAs(u);
      const o = await loadOrganization(w.t.db, ra.actor, w.O1);
      const { caller, decision } = await authorize(deps(), ra, "org.member.manage", o.resource);
      await organizations.removeMember(
        serviceDeps(w.t),
        userCaller(w.users.owner.userId),
        w.O1,
        u.userId,
      );
      await expect(
        invites.create(
          deps(),
          caller,
          decision,
          { scope: "organization", organizationId: w.O1, organizationName: "Org One" },
          { type: "link", role: "admin" },
        ),
      ).rejects.toMatchObject({ code: "not_found" });
      await expect(apiKeys.create(deps(), caller, w.O1, { name: "late" })).rejects.toMatchObject({
        code: "not_found",
      });
      await expect(projects.create(deps(), caller, w.O1, { name: "late" })).rejects.toMatchObject({
        code: "not_found",
      });
      await expect(
        organizations.removeMember(serviceDeps(w.t), caller, w.O1, other.userId),
      ).rejects.toMatchObject({ code: "not_found" });
      expect(await liveInvitesBy(u.userId, w.O1)).toEqual([]);
      expect(await keysBy(u.userId, w.O1)).toEqual([]);
    });
  });

  it("20 rounds of invite and key creations racing a removal leave nothing the removal did not report", async () => {
    for (let round = 0; round < 20; round++) {
      const u = await asOrgAdmin(`round${round}@x.test`);
      await w.t.db
        .insert(schema.projectMember)
        .values({ projectId: w.P1, userId: u.userId, role: "admin" })
        .onConflictDoNothing();
      const creations = [
        ...Array.from({ length: 3 }, () =>
          w.call(u, "POST", `/organizations/${w.O1}/invites`, { type: "link", role: "admin" }),
        ),
        ...Array.from({ length: 3 }, () =>
          w.call(u, "POST", `/projects/${w.P1}/invites`, { type: "link", role: "admin" }),
        ),
        ...Array.from({ length: 2 }, (_, i) =>
          w.call(u, "POST", `/organizations/${w.O1}/api-keys`, { name: `r${round}-${i}` }),
        ),
      ];
      const removal = w.call(w.users.owner, "DELETE", `/organizations/${w.O1}/members/${u.userId}`);
      const [removed, ...results] = await Promise.all([removal, ...creations]);
      if (!removed) throw new Error("no removal response");
      expect(removed.status).toBe(200);
      for (const r of results) expect([201, 404]).toContain(r.status);
      const report = ((await removed.json()) as { removed: { apiKeysCreated: number } }).removed;
      expect(await liveInvitesBy(u.userId, w.O1)).toEqual([]);
      // Keys made before the removal are the organization's and stay; the removal counted them.
      const keys = await keysBy(u.userId, w.O1);
      const created = results.filter((r, i) => i >= 6 && r.status === 201).length;
      if (keys.length !== created || keys.length !== report.apiKeysCreated) {
        throw new Error(
          `round ${round}: keys ${keys.length}, 201s ${created}, reported ${report.apiKeysCreated}, statuses ${results.map((r) => r.status)}`,
        );
      }
    }
  }, 120_000);
});

describe.skipIf(!reachable)("Trial screenshot quota", () => {
  it("parallel uploads across projects cannot both consume the last bytes", async () => {
    const { makePng } = await import("../../test/images");
    const { uploadCall } = await import("../../test/world");
    const w = await createWorld({ env: billingEnv });
    try {
      const png = makePng(64, 64);
      const max = 1024 ** 3;
      await w.t.db.execute(sql`insert into attachment (id, project_id, kind, storage_key,content_type,width,height,size,sha256,uploader_type,uploader_id,expires_at)
   select 'a'||i,${w.P1},'screenshot','test/'||i,'image/png',64,64,2097152-case when i=1 then ${png.length}::int else 0 end,'x','user','seed',now()+interval '1 hour' from generate_series(1,512) i`);
      const responses = await Promise.all(
        [w.P1, w.P2].map((p) => uploadCall(w, w.users.owner, p, png)),
      );
      expect(responses.map((r) => r.status).sort()).toEqual([201, 402]);
      expect(await responses.find((r) => r.status === 402)?.json()).toMatchObject({
        error: { code: "plan_limit_reached", details: { limit: "storageBytes", max, used: max } },
      });
    } finally {
      await w.t.close();
    }
  });
});
