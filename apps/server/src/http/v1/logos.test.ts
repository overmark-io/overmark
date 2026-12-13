import { existsSync } from "node:fs";
import { join } from "node:path";
import { schema } from "@overmark/db";
import { apiErrorSchema, LOGO_LIMITS } from "@overmark/shared";
import type { BrandingResponse } from "@overmark/shared/types";
import { eq, sql } from "drizzle-orm";
import { pino } from "pino";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { renderEmail } from "../../mail/render";
import { resolveBranding } from "../../services/branding";
import { startStorageGc } from "../../storage/gc";
import { createLocalStorage, type LocalStorage } from "../../storage/local";
import { createOffStorage } from "../../storage/off";
import type { Storage } from "../../storage/types";
import { StorageError } from "../../storage/types";
import { JPEG_BASELINE, makePng, textChunk, WEBP_ANIMATED, WEBP_LOSSY } from "../../test/images";
import { tempLocalStorage } from "../../test/storage";
import { createWorld, type World } from "../../test/world";
import { databaseReachable } from "../../test-db";

const reachable = await databaseReachable();

// Notifications design §6 and §10.2 N12: logo upload, serve, replace, remove and GC.

type Cred = Parameters<World["call"]>[0];

describe.skipIf(!reachable)("logos (N12)", () => {
  let w: World;
  let storage: LocalStorage;

  beforeAll(async () => {
    storage = tempLocalStorage();
    w = await createWorld({ storage });
  });
  afterAll(() => w?.t.close());

  const put = (
    path: string,
    bytes: Uint8Array,
    type = "image/png",
    cred: Cred = w.users.owner,
    t = w.t,
  ) => {
    const headers: Record<string, string> = { "content-type": type };
    if (typeof cred === "string") headers.authorization = `Bearer ${cred}`;
    else if (cred && "bearer" in cred) headers.authorization = `Bearer ${cred.bearer}`;
    return t.request(`/api/v1${path}/branding/logo`, {
      method: "PUT",
      headers,
      body: bytes as unknown as NonNullable<RequestInit["body"]>,
    });
  };
  const orgPath = () => `/organizations/${w.O1}`;
  const view = async (res: Response) => {
    expect(res.status).toBe(200);
    return (await res.json()) as BrandingResponse;
  };
  const code = async (res: Response) => apiErrorSchema.parse(await res.json()).error.code;
  const keyOf = async (logoId: string) =>
    (
      await w.t.db
        .select({ k: schema.branding.logoStorageKey })
        .from(schema.branding)
        .where(eq(schema.branding.logoId, logoId))
    )[0]?.k as string;
  const idOf = (url: string | null) => url?.split("/").pop() as string;
  const tombstones = async () =>
    (await w.t.db.select().from(schema.storageDeletion)).map((r) => r.storageKey);

  it("uploads PNG, JPEG and WebP; serves them publicly with immutable caching and an ETag", async () => {
    for (const [bytes, type] of [
      [makePng(400, 80), "image/png"],
      [JPEG_BASELINE, "image/jpeg"],
      [WEBP_LOSSY, "image/webp"],
    ] as const) {
      const body = await view(await put(orgPath(), bytes, type));
      expect(body.branding.logo?.contentType).toBe(type);
      expect(body.branding.logoUrl).toMatch(
        /^http:\/\/localhost:3100\/api\/v1\/logos\/[A-Za-z0-9_-]{20}$/,
      );
      expect(body.resolved.logoUrl).toBe(body.branding.logoUrl);
      const path = new URL(body.branding.logoUrl as string).pathname;
      const res = await w.t.request(path);
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toBe(type);
      expect(res.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
      expect(res.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");
      expect(res.headers.get("cross-origin-resource-policy")).toBe("cross-origin");
      expect(res.headers.get("x-content-type-options")).toBe("nosniff");
      expect(res.headers.get("referrer-policy")).toBe("no-referrer");
      const etag = res.headers.get("etag") as string;
      expect(etag).toMatch(/^"[0-9a-f]{64}"$/);
      const again = await w.t.request(path, { headers: { "if-none-match": etag } });
      expect(again.status).toBe(304);
    }
  });

  it("strips metadata from the stored file", async () => {
    const tagged = makePng(64, 32, { before: [textChunk("Author", "secret-name")] });
    const body = await view(await put(orgPath(), tagged));
    const res = await w.t.request(new URL(body.branding.logoUrl as string).pathname);
    const stored = Buffer.from(await res.arrayBuffer());
    expect(stored.includes(Buffer.from("secret-name"))).toBe(false);
    expect(body.branding.logo).toEqual({
      width: 64,
      height: 32,
      size: stored.length,
      contentType: "image/png",
    });
  });

  it("refuses SVG, GIF, animation, mismatched types and oversize", async () => {
    const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>');
    expect((await put(orgPath(), svg, "image/svg+xml")).status).toBe(415);
    expect((await put(orgPath(), new TextEncoder().encode("GIF89a"), "image/gif")).status).toBe(
      415,
    );
    const animated = await put(orgPath(), WEBP_ANIMATED, "image/webp");
    expect(animated.status).toBe(400);
    expect(await code(animated)).toBe("validation");
    expect((await put(orgPath(), makePng(32, 32), "image/jpeg")).status).toBe(400);
    expect(
      (await put(orgPath(), makePng(32, 32, { header: { width: 2049, height: 32 } }))).status,
    ).toBe(400);
    const big = new Uint8Array(LOGO_LIMITS.maxBytes + 1);
    expect((await put(orgPath(), big)).status).toBe(413);
  });

  it("project admins and reporters are 403; keys may not; other orgs 404", async () => {
    expect(
      (await put(`/projects/${w.P1}`, makePng(32, 32), "image/png", w.users.padmin)).status,
    ).toBe(403);
    expect((await put(`/projects/${w.P1}`, makePng(32, 32), "image/png", w.users.rep)).status).toBe(
      403,
    );
    expect((await put(orgPath(), makePng(32, 32), "image/png", w.users.xowner)).status).toBe(404);
    expect((await put(orgPath(), makePng(32, 32), "image/png", w.keys.rw)).status).toBe(403);
  });

  it("storage off → 403 storage_off; storage error → 503", async () => {
    const off = w.t.rebuild({ storage: createOffStorage() });
    const r1 = await put(orgPath(), makePng(32, 32), "image/png", w.users.owner, off);
    expect(r1.status).toBe(403);
    expect(await code(r1)).toBe("storage_off");
    const broken = createLocalStorage("/nonexistent/overmark-logo-storage");
    await broken.check();
    const r2 = await put(
      orgPath(),
      makePng(32, 32),
      "image/png",
      w.users.owner,
      w.t.rebuild({ storage: broken }),
    );
    expect(r2.status).toBe(503);
    expect(await code(r2)).toBe("storage_unavailable");
  });

  it("replace tombstones the old key; the GC deletes it; remove answers 404 at once", async () => {
    const gc = startStorageGc({
      db: w.t.db,
      storage,
      logger: pino({ level: "silent" }),
      listen: false,
    });
    try {
      const first = await view(await put(orgPath(), makePng(100, 20)));
      const oldId = idOf(first.branding.logoUrl);
      const oldKey = await keyOf(oldId);
      expect(existsSync(join(storage.root, oldKey))).toBe(true);
      const second = await view(await put(orgPath(), makePng(200, 40)));
      expect(idOf(second.branding.logoUrl)).not.toBe(oldId);
      expect(await tombstones()).toContain(oldKey);
      expect((await w.t.request(`/api/v1/logos/${oldId}`)).status).toBe(404);
      await gc.run();
      expect(existsSync(join(storage.root, oldKey))).toBe(false);
      expect(await tombstones()).not.toContain(oldKey);
      // The new key's own tombstone was dropped with the commit.
      const newKey = await keyOf(idOf(second.branding.logoUrl));
      expect(await tombstones()).not.toContain(newKey);

      const audit = await w.t.db
        .select({ meta: schema.auditLog.meta })
        .from(schema.auditLog)
        .where(eq(schema.auditLog.action, "org.branding"));
      expect(audit.at(-1)?.meta).toEqual({
        changed: { logo: { from: oldId, to: idOf(second.branding.logoUrl) } },
      });

      const removed = await view(
        await w.call(w.users.owner, "DELETE", `${orgPath()}/branding/logo`),
      );
      expect(removed.branding.logoUrl).toBeNull();
      expect(removed.branding.logo).toBeNull();
      expect((await w.t.request(new URL(second.branding.logoUrl as string).pathname)).status).toBe(
        404,
      );
      expect(await tombstones()).toContain(newKey);
      await gc.run();
      expect(existsSync(join(storage.root, newKey))).toBe(false);
      // Removing again changes nothing.
      expect((await w.call(w.users.owner, "DELETE", `${orgPath()}/branding/logo`)).status).toBe(
        200,
      );
    } finally {
      await gc.stop();
    }
  });

  it("a project's own logo resolves over the organization's; the email carries it", async () => {
    const org = await view(await put(orgPath(), makePng(64, 64)));
    const proj = await view(await put(`/projects/${w.P1}`, makePng(80, 40)));
    expect(proj.resolved.logoUrl).toBe(proj.branding.logoUrl);
    const bare = await view(await w.call(w.users.owner, "GET", `/projects/${w.P2}/branding`));
    expect(bare.branding.logoUrl).toBeNull();
    expect(bare.resolved.logoUrl).toBe(org.branding.logoUrl);
    const resolved = await resolveBranding(
      w.t.db,
      { projectId: w.P1 },
      { publicUrl: w.t.config.publicUrl },
    );
    const { html } = await renderEmail(
      { template: "verify-email", payload: { url: "https://x.test" } },
      resolved,
    );
    expect(html).toContain(`src="${proj.branding.logoUrl}"`);
  });

  it("project and organization deletes tombstone their keys", async () => {
    const p2 = await view(await put(`/projects/${w.P2}`, makePng(32, 32)));
    const p2Key = await keyOf(idOf(p2.branding.logoUrl));
    expect((await w.call(w.users.owner, "DELETE", `/projects/${w.P2}`)).status).toBe(204);
    expect(await tombstones()).toContain(p2Key);
    const x = await view(
      await put(`/organizations/${w.O2}`, makePng(32, 32), "image/png", w.users.xowner),
    );
    const xKey = await keyOf(idOf(x.branding.logoUrl));
    expect((await w.call(w.users.xowner, "DELETE", `/organizations/${w.O2}`)).status).toBe(204);
    expect(await tombstones()).toContain(xKey);
  });

  it("a failure after the file is written leaves a tombstone that removes it later", async () => {
    const inner = tempLocalStorage();
    await inner.check();
    let written = "";
    const failingAfterPut: Storage = {
      ...inner,
      driver: "local",
      put: async (key, body, type) => {
        await inner.put(key, body, type);
        written = key;
      },
      get: inner.get,
      delete: inner.delete,
      check: inner.check,
      state: inner.state,
    };
    const t2 = w.t.rebuild({ storage: failingAfterPut });
    // The transaction fails: the organization is gone by the time it runs.
    await w.t.db.execute(
      sql`create or replace function overmark_test_fail() returns trigger language plpgsql as $$ begin raise exception 'simulated crash'; end $$`,
    );
    await w.t.db.execute(
      sql`create trigger overmark_test_fail before insert or update on branding for each row execute function overmark_test_fail()`,
    );
    try {
      const res = await put(orgPath(), makePng(32, 32), "image/png", w.users.owner, t2);
      expect(res.status).toBe(500);
    } finally {
      await w.t.db.execute(sql`drop trigger overmark_test_fail on branding`);
      await w.t.db.execute(sql`drop function overmark_test_fail()`);
    }
    expect(written).toMatch(/^logos\//);
    expect(existsSync(join(inner.root, written))).toBe(true);
    const [tomb] = await w.t.db
      .select()
      .from(schema.storageDeletion)
      .where(eq(schema.storageDeletion.storageKey, written));
    expect(tomb).toBeTruthy();
    expect(tomb?.nextAttemptAt.getTime()).toBeGreaterThan(Date.now() + 14 * 60_000);
    // Once due, the GC removes the orphan.
    await w.t.db
      .update(schema.storageDeletion)
      .set({ nextAttemptAt: new Date(Date.now() - 1000) })
      .where(eq(schema.storageDeletion.storageKey, written));
    const gc = startStorageGc({
      db: w.t.db,
      storage: inner,
      logger: pino({ level: "silent" }),
      listen: false,
    });
    try {
      await gc.run();
    } finally {
      await gc.stop();
    }
    expect(existsSync(join(inner.root, written))).toBe(false);
  });

  it("a put failure → 503 and the tombstone stays", async () => {
    const inner = tempLocalStorage();
    await inner.check();
    const failing: Storage = {
      ...inner,
      driver: "local",
      put: async () => {
        throw new StorageError("local put EIO");
      },
      get: inner.get,
      delete: inner.delete,
      check: inner.check,
      state: inner.state,
    };
    const res = await put(
      orgPath(),
      makePng(32, 32),
      "image/png",
      w.users.owner,
      w.t.rebuild({ storage: failing }),
    );
    expect(res.status).toBe(503);
    const tombs = await tombstones();
    expect(tombs.some((k) => k.startsWith(`logos/${w.O1}/`))).toBe(true);
  });

  it("GET of an unknown or malformed id is 404 without a query", async () => {
    expect((await w.t.request("/api/v1/logos/AAAAAAAAAAAAAAAAAAAA")).status).toBe(404);
    expect((await w.t.request("/api/v1/logos/a%00b")).status).toBe(404);
  });
});
