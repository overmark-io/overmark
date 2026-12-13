import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { brotliDecompressSync, gunzipSync } from "node:zlib";
import { createDb, type Db, migrate, readMigrationJournal, schema } from "@overmark/db";
import { apiErrorSchema, healthResponseSchema } from "@overmark/shared";
import { eq } from "drizzle-orm";
import { pino } from "pino";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import pkg from "../package.json" with { type: "json" };
import { type AppDeps, createApp, readThemeCookie, SPA_CSP, withTheme } from "./app";
import { createAuth } from "./auth/auth";
import { disabledMailer } from "./mail/types";
import { resolvePaths } from "./paths";
import { testConfig } from "./test/harness";
import { createTestDatabase, databaseReachable, TEST_ADMIN_URL } from "./test-db";

const reachable = await databaseReachable();
if (!reachable) {
  console.warn(
    `\n[overmark] Skipping database integration tests: no Postgres at ${new URL(TEST_ADMIN_URL).host}.` +
      "\n[overmark] Start Postgres and run `pnpm db:create`, or set TEST_DATABASE_URL.\n",
  );
}

const logger = pino({ level: "silent" });
const { migrationsFolder } = resolvePaths();
const journal = readMigrationJournal(migrationsFolder);

// Fixture assets so these tests don't depend on `pnpm build` having run.
const assetsDir = mkdtempSync(join(tmpdir(), "overmark-assets-"));
const widgetFile = join(assetsDir, "widget", "w.js");
const dashboardDir = join(assetsDir, "dashboard");
mkdirSync(join(assetsDir, "widget"));
mkdirSync(join(dashboardDir, "assets"), { recursive: true });
writeFileSync(widgetFile, "window.Overmark={};");
const BUNDLE = "app.0123456789abcdef.js";
const bundleText = `/* bundle */${"console.log('overmark');".repeat(50)}`;
writeFileSync(join(assetsDir, "widget", BUNDLE), bundleText);
const CHUNK = "capture.0123456789abcdef.mjs";
const chunkText = "export const shoot = () => 1;";
writeFileSync(join(assetsDir, "widget", CHUNK), chunkText);
writeFileSync(
  join(dashboardDir, "index.html"),
  '<!doctype html><html lang="en"><title>Overmark</title></html>',
);
writeFileSync(join(dashboardDir, "assets", "app-abc123.js"), "console.log(1)");
const paths = { migrationsFolder, widgetFile, dashboardDir };
const config = testConfig();

function makeApp(db: Db, overrides: Partial<AppDeps> = {}) {
  const auth = createAuth({ db, config, mailer: disabledMailer, logger });
  return createApp({
    db,
    auth,
    config,
    mailer: disabledMailer,
    journal,
    paths,
    logger,
    ...overrides,
  });
}

afterAll(() => rmSync(assetsDir, { recursive: true, force: true }));

describe.skipIf(!reachable)("with a real Postgres", () => {
  let testDb: Awaited<ReturnType<typeof createTestDatabase>>;
  let db: Db;

  beforeAll(async () => {
    testDb = await createTestDatabase();
    db = createDb(testDb.url);
  });

  afterAll(async () => {
    await db?.$client.end({ timeout: 5 });
    await testDb?.drop();
  });

  const app = () => makeApp(db);

  describe("migrate", () => {
    it("reports pending migrations on a fresh database", async () => {
      const res = await app().request("/api/health");
      expect(res.status).toBe(503);
      expect(healthResponseSchema.parse(await res.json())).toMatchObject({
        status: "error",
        db: "ok",
        migrations: "pending",
      });
    });

    it("applies every migration once, even with two instances racing", async () => {
      const results = await Promise.all([
        migrate(testDb.url, migrationsFolder),
        migrate(testDb.url, migrationsFolder),
      ]);
      const applied = results.flatMap((r) => r.applied).sort();
      expect(applied).toEqual(journal.map((m) => m.tag).sort());

      const rows = await db.$client`select count(*)::int as n from drizzle.__drizzle_migrations`;
      expect(rows[0]?.n).toBe(journal.length);
    });

    it("applies nothing the second time", async () => {
      expect(await migrate(testDb.url, migrationsFolder)).toEqual({ applied: [] });
    });

    it("creates the instance_setting table", async () => {
      const { instanceSetting } = schema;
      await db.insert(instanceSetting).values({ key: "k", value: { a: 1 } });
      const [row] = await db.select().from(instanceSetting).where(eq(instanceSetting.key, "k"));
      expect(row?.value).toEqual({ a: 1 });
      expect(row?.updatedAt).toBeInstanceOf(Date);
    });
  });

  describe("GET /api/health", () => {
    it("returns 200 when the database answers and migrations are applied", async () => {
      const res = await app().request("/api/health");
      expect(res.status).toBe(200);
      expect(res.headers.get("cache-control")).toBe("no-store");
      expect(healthResponseSchema.parse(await res.json())).toEqual({
        status: "ok",
        version: pkg.version,
        db: "ok",
        migrations: "ok",
        storage: "off",
      });
    });

    it("returns 503 naming migrations when this build has newer ones", async () => {
      const ahead = [...journal, { tag: "9999_future", when: Date.now() + 1e9 }];
      const res = await makeApp(db, { journal: ahead }).request("/api/health");
      expect(res.status).toBe(503);
      expect(await res.json()).toMatchObject({ db: "ok", migrations: "pending" });
    });
  });

  describe("GET /w.js", () => {
    it("serves the widget with a short max-age and an ETag", async () => {
      const res = await app().request("/w.js");
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toMatch(/^text\/javascript/);
      expect(res.headers.get("cache-control")).toBe("public, max-age=300");
      expect(res.headers.get("etag")).toMatch(/^".+"$/);
      expect(await res.text()).toBe("window.Overmark={};");
    });

    it("answers 304 when the ETag matches", async () => {
      const first = await app().request("/w.js");
      const etag = first.headers.get("etag") ?? "";
      const res = await app().request("/w.js", { headers: { "If-None-Match": etag } });
      expect(res.status).toBe(304);
      expect(await res.text()).toBe("");
    });

    it("may be loaded by any site, as script, also from pages with COEP", async () => {
      const res = await app().request("/w.js");
      expect(res.headers.get("access-control-allow-origin")).toBe("*");
      expect(res.headers.get("cross-origin-resource-policy")).toBe("cross-origin");
      expect(res.headers.get("x-content-type-options")).toBe("nosniff");
      expect(res.headers.get("content-type")).toBe("text/javascript; charset=utf-8");
      expect(res.headers.get("vary")).toBe("Accept-Encoding");
    });
  });

  describe("GET /w/capture.<hash>.mjs (screenshots design §4.1)", () => {
    it("serves the capture chunk with the bundle's headers", async () => {
      const res = await app().request(`/w/${CHUNK}`);
      expect(res.status).toBe(200);
      expect(res.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
      expect(res.headers.get("access-control-allow-origin")).toBe("*");
      expect(res.headers.get("cross-origin-resource-policy")).toBe("cross-origin");
      expect(res.headers.get("x-content-type-options")).toBe("nosniff");
      expect(res.headers.get("content-type")).toBe("text/javascript; charset=utf-8");
      expect(await res.text()).toBe(chunkText);
    });

    it.each([
      "capture.0123456789abcdef.js",
      "capture.0123456789ABCDEF.mjs",
      "capture.123.mjs",
      "app.0123456789abcdef.mjs",
      "capture.fedcba9876543210.mjs",
    ])("404s for %s", async (name) => {
      const res = await app().request(`/w/${name}`);
      expect(res.status).toBe(404);
      expect(res.headers.get("cache-control")).toBe("no-store");
    });
  });

  describe("GET /w/app.<hash>.js (widget design §1.2)", () => {
    it("serves the bundle as immutable with the widget headers", async () => {
      const res = await app().request(`/w/${BUNDLE}`);
      expect(res.status).toBe(200);
      expect(res.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
      expect(res.headers.get("access-control-allow-origin")).toBe("*");
      expect(res.headers.get("cross-origin-resource-policy")).toBe("cross-origin");
      expect(res.headers.get("x-content-type-options")).toBe("nosniff");
      expect(res.headers.get("content-type")).toBe("text/javascript; charset=utf-8");
      expect(res.headers.get("content-encoding")).toBeNull();
      expect(await res.text()).toBe(bundleText);
    });

    it.each([
      "app.0123456789abcdee.js",
      "app.0123456789ABCDEF.js",
      "app.0123456789abcdef.css",
      "app.123.js",
      "w.js",
      "..%2Fw.js",
      "manifest.json",
    ])("404s with no-store for %s", async (name) => {
      const res = await app().request(`/w/${name}`);
      expect(res.status).toBe(404);
      expect(res.headers.get("cache-control")).toBe("no-store");
    });

    it("chooses Brotli, then gzip, by Accept-Encoding, with suffixed ETags", async () => {
      const plain = await app().request(`/w/${BUNDLE}`);
      const etag = (plain.headers.get("etag") ?? "").slice(1, -1);
      const br = await app().request(`/w/${BUNDLE}`, {
        headers: { "Accept-Encoding": "gzip, deflate, br" },
      });
      expect(br.headers.get("content-encoding")).toBe("br");
      expect(br.headers.get("etag")).toBe(`"${etag}-br"`);
      expect(br.headers.get("vary")).toBe("Accept-Encoding");
      expect(brotliDecompressSync(Buffer.from(await br.arrayBuffer())).toString()).toBe(bundleText);

      const gz = await app().request(`/w/${BUNDLE}`, {
        headers: { "Accept-Encoding": "gzip, br;q=0" },
      });
      expect(gz.headers.get("content-encoding")).toBe("gzip");
      expect(gz.headers.get("etag")).toBe(`"${etag}-gz"`);
      expect(gunzipSync(Buffer.from(await gz.arrayBuffer())).toString()).toBe(bundleText);

      const none = await app().request(`/w/${BUNDLE}`, {
        headers: { "Accept-Encoding": "identity" },
      });
      expect(none.headers.get("content-encoding")).toBeNull();
      expect(none.headers.get("etag")).toBe(`"${etag}"`);
    });

    it("answers 304 only for the ETag of the same encoding", async () => {
      const br = await app().request(`/w/${BUNDLE}`, { headers: { "Accept-Encoding": "br" } });
      const etag = br.headers.get("etag") ?? "";
      const same = await app().request(`/w/${BUNDLE}`, {
        headers: { "Accept-Encoding": "br", "If-None-Match": etag },
      });
      expect(same.status).toBe(304);
      expect(same.headers.get("vary")).toBe("Accept-Encoding");
      const other = await app().request(`/w/${BUNDLE}`, {
        headers: { "Accept-Encoding": "gzip", "If-None-Match": etag },
      });
      expect(other.status).toBe(200);
    });

    it("picks up a changed file", async () => {
      const name = "app.fedcba9876543210.js";
      const file = join(assetsDir, "widget", name);
      writeFileSync(file, "one");
      const a = await app().request(`/w/${name}`);
      expect(await a.text()).toBe("one");
      await new Promise((resolve) => setTimeout(resolve, 20));
      writeFileSync(file, "two two");
      const b = await app().request(`/w/${name}`);
      expect(await b.text()).toBe("two two");
      expect(b.headers.get("etag")).not.toBe(a.headers.get("etag"));
    });
  });

  describe("routing", () => {
    it.each(["/api/nope", "/api/health/extra", "/api"])("returns JSON 404 for %s", async (path) => {
      const res = await app().request(path);
      expect(res.status).toBe(404);
      expect(apiErrorSchema.parse(await res.json()).error.code).toBe("not_found");
    });

    it("returns JSON 404 for unknown API methods too", async () => {
      const res = await app().request("/api/anything", { method: "POST" });
      expect(res.status).toBe(404);
      expect(res.headers.get("content-type")).toMatch(/application\/json/);
    });

    it.each(["/", "/projects/123", "/settings"])("serves the SPA for %s", async (path) => {
      const res = await app().request(path);
      expect(res.status).toBe(200);
      expect(await res.text()).toContain("<title>Overmark</title>");
    });

    it("serves hashed assets as immutable and 404s on missing files", async () => {
      const asset = await app().request("/assets/app-abc123.js");
      expect(asset.status).toBe(200);
      expect(asset.headers.get("cache-control")).toContain("immutable");
      expect((await app().request("/assets/missing.js")).status).toBe(404);
    });
  });
});

describe.skipIf(!reachable)("SPA security headers and theme (dashboard design SA8)", () => {
  let testDb: Awaited<ReturnType<typeof createTestDatabase>>;
  let db: Db;
  beforeAll(async () => {
    testDb = await createTestDatabase();
    db = createDb(testDb.url);
  });
  afterAll(async () => {
    await db?.$client.end({ timeout: 5 });
    await testDb?.drop();
  });

  const SPA = {
    "x-frame-options": "DENY",
    "x-content-type-options": "nosniff",
    "referrer-policy": "same-origin",
    "cross-origin-opener-policy": "same-origin",
    "permissions-policy": "camera=(), microphone=(), geolocation=()",
  };

  it.each(["/", "/index.html", "/p/x/comments", "/sign-in"])(
    "%s: a document with the CSP and every header",
    async (path) => {
      const res = await makeApp(db).request(path);
      expect(res.status).toBe(200);
      expect(res.headers.get("content-security-policy")).toBe(SPA_CSP);
      expect(SPA_CSP).not.toMatch(/unsafe-inline|unsafe-eval/);
      for (const [name, value] of Object.entries(SPA)) expect(res.headers.get(name)).toBe(value);
      expect(res.headers.get("cache-control")).toBe("no-cache");
    },
  );

  it("/assets/<file>: every header but the CSP", async () => {
    const res = await makeApp(db).request("/assets/app-abc123.js");
    expect(res.status).toBe(200);
    for (const [name, value] of Object.entries(SPA)) expect(res.headers.get(name)).toBe(value);
    expect(res.headers.get("content-security-policy")).toBeNull();
  });

  it.each(["/w.js", `/w/${BUNDLE}`, "/api/health", "/api/v1/instance"])(
    "%s: none of the SPA's headers",
    async (path) => {
      const res = await makeApp(db).request(path);
      expect(res.headers.get("content-security-policy")).toBeNull();
      expect(res.headers.get("x-frame-options")).toBeNull();
      expect(res.headers.get("cross-origin-opener-policy")).toBeNull();
    },
  );

  it("the theme cookie paints data-theme on <html>; anything else is ignored", async () => {
    const get = async (cookie?: string) =>
      (await makeApp(db).request("/inbox", { headers: cookie ? { cookie } : {} })).text();
    expect(await get("overmark-theme=dark")).toContain('<html lang="en" data-theme="dark">');
    expect(await get("a=1; overmark-theme=light")).toContain('data-theme="light"');
    for (const bad of [undefined, "overmark-theme=blue", 'overmark-theme="><script>', "x=dark"]) {
      const html = await get(bad);
      expect(html).not.toContain("data-theme");
      expect(html).toContain('<html lang="en">');
    }
    expect(
      await (await makeApp(db).request("/", { headers: { cookie: "overmark-theme=dark" } })).text(),
    ).toContain('data-theme="dark"');
  });

  it("withTheme replaces an attribute the file already has", () => {
    expect(withTheme('<html data-theme="light" lang="en">', "dark")).toBe(
      '<html lang="en" data-theme="dark">',
    );
    expect(readThemeCookie("overmark-theme=dark")).toBe("dark");
    expect(readThemeCookie("overmark-theme=Dark")).toBeNull();
  });
});

describe("GET /api/health without a database", () => {
  it("returns 503 naming the database", async () => {
    // Nothing listens on port 1; the connection is refused immediately.
    const db = createDb("postgres://x:x@127.0.0.1:1/x", { max: 1, connectTimeout: 1 });
    try {
      const res = await makeApp(db).request("/api/health");
      expect(res.status).toBe(503);
      expect(healthResponseSchema.parse(await res.json())).toEqual({
        status: "error",
        version: pkg.version,
        db: "error",
        migrations: "unknown",
        storage: "off",
      });
    } finally {
      await db.$client.end({ timeout: 1 });
    }
  });
});
