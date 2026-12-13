import { Writable } from "node:stream";
import { newId, schema } from "@overmark/db";
import { ApiError, apiErrorSchema } from "@overmark/shared";
import { and, eq } from "drizzle-orm";
import { Hono } from "hono";
import { pino } from "pino";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MAX_BODY_BYTES } from "../../app";
import { createPlans, type Plans } from "../../plans";
import * as apiKeys from "../../services/api-keys";
import * as organizations from "../../services/organizations";
import { createTestApp, jsonHeaders } from "../../test/harness";
import { insertProject, userCaller } from "../../test/helpers";
import { createWorld, type World } from "../../test/world";
import { databaseReachable } from "../../test-db";
import { createErrorHandler } from "../errors";

// Review M2 (instance admin writes that change nothing), M4 (body size), M5 (control
// characters, path ids, error logs), L1 (API key creation), and Better Auth's own limiter.

const reachable = await databaseReachable();

/** A logger whose lines can be read back. */
function capturingLogger() {
  const lines: string[] = [];
  const stream = new Writable({
    write(chunk, _encoding, callback) {
      lines.push(String(chunk));
      callback();
    },
  });
  return { logger: pino({ level: "info" }, stream), lines };
}

describe.skipIf(!reachable)("hardening", () => {
  let w: World;
  beforeAll(async () => {
    w = await createWorld();
  });
  afterAll(() => w?.t.close());

  const code = async (res: Response) => apiErrorSchema.parse(await res.json()).error.code;

  describe("M2: the instance admin in a foreign organization is always on record", () => {
    const accessRows = async (organizationId: string) =>
      w.t.db
        .select()
        .from(schema.auditLog)
        .where(
          and(
            eq(schema.auditLog.organizationId, organizationId),
            eq(schema.auditLog.actorId, w.users.root.userId),
          ),
        );

    it.each([
      ["PATCH project {}", (x: World) => ["PATCH", `/projects/${x.X1}`] as const],
      ["PATCH organization {}", (x: World) => ["PATCH", `/organizations/${x.O2}`] as const],
      [
        "PUT organization branding {}",
        (x: World) => ["PUT", `/organizations/${x.O2}/branding`] as const,
      ],
      ["PUT project branding {}", (x: World) => ["PUT", `/projects/${x.X1}/branding`] as const],
    ])("%s writes instance.access", async (_label, route) => {
      // A fresh organization each time, so the 15-minute throttle does not hide a row.
      const owner = await w.t.user(`m2-${newId().toLowerCase()}@x.test`);
      const org = (
        await organizations.create(
          w.t.db,
          userCaller(owner.userId),
          { name: "M2 Org" },
          owner.userId,
        )
      ).id;
      const projectId = await insertProject(w.t.db, org);
      const x = { ...w, O2: org, X1: projectId } as World;
      expect(await accessRows(org)).toHaveLength(0);

      const [method, path] = route(x);
      const res = await w.call(w.users.root, method, path, {});
      expect(res.status).toBe(200);
      const rows = await accessRows(org);
      expect(rows.map((r) => [r.action, r.via])).toEqual([["instance.access", "instance"]]);
    });
  });

  it("N12: the instance admin naming a foreign organization without projects is on record", async () => {
    const empty = (
      await organizations.create(
        w.t.db,
        userCaller(w.users.xowner.userId),
        { name: "Empty" },
        w.users.xowner.userId,
      )
    ).id;
    const res = await w.call(w.users.root, "GET", `/projects?organizationId=${empty}`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ projects: [] });
    const rows = await w.t.db
      .select()
      .from(schema.auditLog)
      .where(
        and(
          eq(schema.auditLog.action, "instance.access"),
          eq(schema.auditLog.organizationId, empty),
        ),
      );
    expect(rows).toHaveLength(1);
    // An id that names no organization is just an empty list, and leaves no row.
    const none = await w.call(w.users.root, "GET", "/projects?organizationId=doesnotexist");
    expect(await none.json()).toEqual({ projects: [] });
  });

  describe("M4: request bodies are limited", () => {
    const big = JSON.stringify({ token: "x".repeat(MAX_BODY_BYTES) });

    it("an oversized body on /api/v1 is 413 before it is parsed", async () => {
      const huge = await w.t.request("/api/v1/invites/lookup", {
        method: "POST",
        headers: jsonHeaders(),
        body: big,
      });
      expect(huge.status).toBe(413);
      expect(await code(huge)).toBe("payload_too_large");
    });

    it("an oversized body on /api/auth is 413", async () => {
      const res = await w.t.request("/api/auth/sign-in/email", {
        method: "POST",
        headers: jsonHeaders(),
        body: JSON.stringify({ email: "a@x.test", password: "p".repeat(MAX_BODY_BYTES) }),
      });
      expect(res.status).toBe(413);
    });

    it("a chunked body without Content-Length is counted too", async () => {
      const chunks = new ReadableStream({
        start(controller) {
          for (let i = 0; i < 20; i++)
            controller.enqueue(new TextEncoder().encode("x".repeat(8192)));
          controller.close();
        },
      });
      const res = await w.t.request("/api/v1/invites/lookup", {
        method: "POST",
        headers: jsonHeaders(),
        body: chunks,
        // Node needs this for a stream body.
        duplex: "half",
      });
      expect(res.status).toBe(413);
    });
  });

  describe("M5: control characters and bad ids are 400/404, never 500", () => {
    it.each([
      [
        "project name",
        (x: World) => ["POST", `/organizations/${x.O1}/projects`, { name: "a\u0000b" }] as const,
      ],
      [
        "organization name",
        (x: World) => ["PATCH", `/organizations/${x.O1}`, { name: "a\nb" }] as const,
      ],
      [
        "brand name",
        (x: World) =>
          ["PUT", `/organizations/${x.O1}/branding`, { brandName: "a\u0000b" }] as const,
      ],
      [
        "API key name",
        (x: World) => ["POST", `/organizations/${x.O1}/api-keys`, { name: "a\u0007b" }] as const,
      ],
      [
        "project ids",
        (x: World) =>
          [
            "POST",
            `/organizations/${x.O1}/api-keys`,
            { name: "k", projectIds: ["a\u0000b"] },
          ] as const,
      ],
      [
        "transfer user id",
        (x: World) => ["POST", `/organizations/${x.O1}/transfer`, { userId: "a\u0000b" }] as const,
      ],
    ])("%s with a control character → 400", async (_label, route) => {
      const [method, path, body] = route(w);
      const res = await w.call(w.users.owner, method, path, body);
      expect(res.status).toBe(400);
      expect(await code(res)).toBe("validation");
    });

    it("a guest name with a control character → 400", async () => {
      const res = await w.call(null, "POST", "/invites/guest", {
        token: "omi_xxxxxxxxxxxx",
        name: "a\u0000b",
      });
      expect(res.status).toBe(400);
    });

    it.each([
      "/organizations/a%00b",
      "/organizations/a%00b/members",
      "/projects/a%00b",
      "/projects/a%20b/members",
      `/organizations/${"x".repeat(65)}`,
    ])("GET %s → 404", async (path) => {
      const res = await w.call(w.users.owner, "GET", path);
      expect(res.status).toBe(404);
    });

    it("a nested id with a NUL byte → 404", async () => {
      const res = await w.call(w.users.owner, "DELETE", `/organizations/${w.O1}/members/a%00b`);
      expect(res.status).toBe(404);
      const inv = await w.call(w.users.owner, "DELETE", `/projects/${w.P1}/invites/a%00b`);
      expect(inv.status).toBe(404);
    });

    it("?organizationId with a NUL byte → 400", async () => {
      const res = await w.call(w.users.owner, "GET", "/projects?organizationId=a%00b");
      expect(res.status).toBe(400);
    });

    it("an unhandled database error is logged without the statement's parameters or the query string", async () => {
      // A NUL byte straight into a query, as a future bug might, behind the app's error handler.
      const { logger, lines } = capturingLogger();
      const app = new Hono();
      app.onError(createErrorHandler(logger));
      app.get("/fail", async () => {
        await w.t.db.select().from(schema.user).where(eq(schema.user.email, "secret-param\u0000"));
        return new Response("unreachable");
      });
      const res = await app.request("/fail?token=query-secret");
      expect(res.status).toBe(500);
      const text = lines.join("\n");
      expect(text).toContain("unhandled error");
      expect(text).toContain('"code":"22021"');
      expect(text).not.toContain("secret-param");
      expect(text).not.toContain("query-secret");
      expect(text).not.toContain("params");
    });
  });
});

describe.skipIf(!reachable)(
  "L1: API key creation is atomic with its plan check and audit row",
  () => {
    it("concurrent creates cannot exceed the plan limit", async () => {
      const plans: Plans = {
        getLimits: async () => ({
          projects: null,
          members: null,
          apiKeys: 3,
          commentsPerProject: null,
          storageBytes: null,
        }),
        assertWithin: async (_db, _org, key, n) => {
          if (key === "apiKeys" && n >= 3) {
            throw new ApiError("plan_limit_reached", "limit");
          }
        },
        assertRoom: async () => {},
      };
      const t = await createTestApp({ openSignup: true });
      try {
        const owner = await t.user("owner@x.test");
        const org = (
          await organizations.create(t.db, userCaller(owner.userId), { name: "Keys" }, owner.userId)
        ).id;
        const deps = { db: t.db, auth: t.auth, plans };
        const results = await Promise.allSettled(
          Array.from({ length: 8 }, (_, i) =>
            apiKeys.create(deps, userCaller(owner.userId), org, { name: `k${i}` }),
          ),
        );
        expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(3);
        const keys = await t.db
          .select()
          .from(schema.apikey)
          .where(eq(schema.apikey.referenceId, org));
        expect(keys).toHaveLength(3);
        const audit = await t.db
          .select()
          .from(schema.auditLog)
          .where(
            and(
              eq(schema.auditLog.action, "apikey.create"),
              eq(schema.auditLog.organizationId, org),
            ),
          );
        expect(audit).toHaveLength(3);
      } finally {
        await t.close();
      }
    });

    it("a failure after the plugin's insert leaves no key behind", async () => {
      const t = await createTestApp({ openSignup: true });
      try {
        const owner = await t.user("owner@x.test");
        const org = (
          await organizations.create(t.db, userCaller(owner.userId), { name: "Keys" }, owner.userId)
        ).id;
        // A caller label the audit insert refuses (NUL byte) makes the audit row fail.
        const bad = { ...userCaller(owner.userId), label: "bad\u0000label" };
        await expect(
          apiKeys.create({ db: t.db, auth: t.auth, plans: createPlans(t.config) }, bad, org, {
            name: "k",
          }),
        ).rejects.toThrow();
        expect(
          await t.db.select().from(schema.apikey).where(eq(schema.apikey.referenceId, org)),
        ).toEqual([]);
      } finally {
        await t.close();
      }
    });
  },
);

describe.skipIf(!reachable)("Better Auth's limiter with NODE_ENV=production", () => {
  it("enforces the custom sign-up rule and the built-in sign-in rule per client address", async () => {
    const t = await createTestApp({
      env: { NODE_ENV: "production", TRUSTED_PROXY_HOPS: "1" },
      openSignup: true,
    });
    try {
      const post = (path: string, body: unknown, ip: string) =>
        t.request(`/api/auth${path}`, {
          method: "POST",
          headers: jsonHeaders({ "x-forwarded-for": ip }),
          body: JSON.stringify(body),
        });
      const signUps: number[] = [];
      for (let i = 0; i < 7; i++) {
        signUps.push(
          (
            await post(
              "/sign-up/email",
              { email: `rl${i}@x.test`, password: "correct horse battery", name: "x" },
              "10.0.0.1",
            )
          ).status,
        );
      }
      expect(signUps).toEqual([200, 200, 200, 200, 200, 429, 429]);
      // Another address has its own bucket.
      expect(
        (
          await post(
            "/sign-up/email",
            { email: "other@x.test", password: "correct horse battery", name: "x" },
            "10.0.0.2",
          )
        ).status,
      ).toBe(200);

      const signIns: number[] = [];
      for (let i = 0; i < 5; i++) {
        signIns.push(
          (
            await post(
              "/sign-in/email",
              { email: "rl0@x.test", password: "wrong password!" },
              "10.0.0.3",
            )
          ).status,
        );
      }
      expect(signIns).toEqual([401, 401, 401, 429, 429]);
      // A client-sent x-overmark-client-ip is ignored: still the same bucket.
      const spoof = await t.request("/api/auth/sign-in/email", {
        method: "POST",
        headers: jsonHeaders({ "x-forwarded-for": "10.0.0.3", "x-overmark-client-ip": "10.9.9.9" }),
        body: JSON.stringify({ email: "rl0@x.test", password: "wrong password!" }),
      });
      expect(spoof.status).toBe(429);
      // get-session is exempt.
      for (let i = 0; i < 5; i++) {
        const res = await t.request("/api/auth/get-session", {
          headers: { "x-forwarded-for": "10.0.0.4" },
        });
        expect(res.status).toBe(200);
      }
    } finally {
      await t.close();
    }
  });
});

describe.skipIf(!reachable)(
  "V7: a busy row or a slow statement answers 503 with Retry-After",
  () => {
    it("a lock timeout on a write → 503 busy, Retry-After, a warning without stack", async () => {
      const { logger, lines } = capturingLogger();
      const t = await createTestApp({
        openSignup: true,
        logger,
        dbTimeouts: { lockTimeoutMs: 300 },
      });
      const { default: postgres } = await import("postgres");
      const other = postgres(t.url, { max: 1, onnotice: () => {} });
      try {
        const owner = await t.user("busy-owner@x.test");
        const org = await organizations.create(
          t.db,
          userCaller(owner.userId),
          { name: "Busy" },
          owner.userId,
        );
        let release = () => {};
        const holding = new Promise<void>((resolve) => {
          release = resolve;
        });
        let locked = () => {};
        const isLocked = new Promise<void>((resolve) => {
          locked = resolve;
        });
        const hold = other.begin(async (sql) => {
          await sql`select 1 from organization where id = ${org.id} for update`;
          locked();
          await holding;
        });
        await isLocked;
        const call = (method: string, path: string, body: unknown) =>
          t.request(`/api/v1${path}`, {
            method,
            headers: jsonHeaders({ cookie: owner.cookie }),
            body: JSON.stringify(body),
          });
        for (const res of [
          await call("PATCH", `/organizations/${org.id}`, { name: "Renamed" }),
          await call("POST", `/organizations/${org.id}/projects`, { name: "Site" }),
        ]) {
          expect(res.status).toBe(503);
          expect(res.headers.get("retry-after")).toBe("5");
          expect(apiErrorSchema.parse(await res.json()).error.code).toBe("busy");
        }
        release();
        await hold;
        const text = lines.join("\n");
        expect(text).toContain('"msg":"database busy"');
        expect(text).toContain('"code":"55P03"');
        expect(text).not.toContain("unhandled error");
        expect(text).not.toContain('"stack"');
        expect(text).toMatch(/"status":503/);
      } finally {
        await other.end({ timeout: 1 });
        await t.close();
      }
    });

    it("a statement timeout → 503 busy as well", async () => {
      const { logger } = capturingLogger();
      const t = await createTestApp({ logger, dbTimeouts: { statementTimeoutMs: 100 } });
      try {
        const app = new Hono();
        app.onError(createErrorHandler(logger));
        app.get("/slow", async () => {
          await t.db.execute((await import("drizzle-orm")).sql`select pg_sleep(1)`);
          return new Response("unreachable");
        });
        const res = await app.request("/slow");
        expect(res.status).toBe(503);
        expect(res.headers.get("retry-after")).toBe("5");
        expect(apiErrorSchema.parse(await res.json()).error.code).toBe("busy");
      } finally {
        await t.close();
      }
    });
  },
);

describe("V10: a client that closes the connection while its body is read", () => {
  it("is not logged as an error and not answered 500", async () => {
    const { logger, lines } = capturingLogger();
    const app = new Hono();
    app.onError(createErrorHandler(logger));
    app.post("/read", async () => {
      // What Node throws from the body stream when the socket closes mid-body.
      const error = Object.assign(new Error("aborted"), { code: "ECONNRESET" });
      throw error;
    });
    const res = await app.request("/read", { method: "POST", body: "x" });
    expect(res.status).toBe(499);
    const text = lines.join("\n");
    expect(text).toContain("client closed the connection");
    expect(text).not.toContain("unhandled error");
    expect(text).not.toContain('"stack"');
    expect(text).not.toMatch(/"level":50/);
  });

  it("over a real socket: closing mid-body leaves no error line and no 500 in the request log", async () => {
    const { logger, lines } = capturingLogger();
    const t = await createTestApp({ logger });
    const { startServer } = await import("../server");
    const { connect } = await import("node:net");
    const server = startServer(t.app.fetch, 0, () => {});
    try {
      await new Promise<void>((resolve) => server.once("listening", () => resolve()));
      const { port } = server.address() as import("node:net").AddressInfo;
      const socket = connect(port, "127.0.0.1");
      await new Promise<void>((resolve) => socket.once("connect", () => resolve()));
      socket.write(
        [
          "POST /api/v1/invites/lookup HTTP/1.1",
          `Host: 127.0.0.1:${port}`,
          "Content-Type: application/json",
          "Content-Length: 1000",
          "",
          '{"token":"',
        ].join("\r\n"),
      );
      await new Promise((resolve) => setTimeout(resolve, 100));
      socket.destroy();
      await new Promise((resolve) => setTimeout(resolve, 300));
      const text = lines.join("\n");
      expect(text).not.toContain("unhandled error");
      expect(text).not.toMatch(/"level":50/);
      expect(text).not.toMatch(/"status":500/);
      expect(text).toContain("client closed the connection");
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await t.close();
    }
  });
});
