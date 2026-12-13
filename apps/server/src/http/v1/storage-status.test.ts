import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { migrate, newId, schema } from "@overmark/db";
import { healthResponseSchema } from "@overmark/shared";
import type { InstanceSettingsResponse } from "@overmark/shared/types";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { resolvePaths } from "../../paths";
import { createLocalStorage } from "../../storage/local";
import { createOffStorage } from "../../storage/off";
import { createTestApp, TEST_ORIGIN } from "../../test/harness";
import { makePng } from "../../test/images";
import {
  COMMENT_DOMAINS,
  createWorld,
  postComment,
  seedComments,
  uploadImage,
  type World,
} from "../../test/world";
import { databaseReachable } from "../../test-db";
import { startServer } from "../server";

// Screenshots design §10.3 tests 3, 12 and 14: an upload is authorized only once its body has
// arrived; health, instance status and widget config report storage; migrations 0010/0011 on an
// empty and a populated database, and the Drizzle snapshot has no pending change.

const reachable = await databaseReachable();
const SHOP = `https://${COMMENT_DOMAINS.P1}`;
const PNG = makePng(48, 32);

describe.skipIf(!reachable)("test 3: body first on uploads", () => {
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

  it("an upload parked before its body and sent after the member's removal → refused, no row", async () => {
    const u = await w.t.user(`park-${newId()}@x.test`, "Parked");
    await w.t.db
      .insert(schema.projectMember)
      .values({ projectId: w.P1, userId: u.userId, role: "reporter" });
    const socket = connect(port, "127.0.0.1");
    let response = "";
    const done = new Promise<number>((resolve, reject) => {
      socket.on("data", (chunk) => {
        response += chunk.toString("utf8");
      });
      socket.on("error", reject);
      socket.on("close", () => resolve(Number(/^HTTP\/1\.1 (\d{3})/.exec(response)?.[1] ?? 0)));
    });
    await new Promise<void>((resolve) => socket.once("connect", () => resolve()));
    socket.write(
      [
        `POST /api/v1/projects/${w.P1}/uploads HTTP/1.1`,
        `Host: ${new URL(TEST_ORIGIN).host}`,
        `Content-Length: ${PNG.length}`,
        "Content-Type: image/png",
        `Authorization: Bearer ${u.bearer}`,
        "Connection: close",
        "",
        "",
      ].join("\r\n"),
    );
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(
      (await w.call(w.users.padmin, "DELETE", `/projects/${w.P1}/members/${u.userId}`)).status,
    ).toBe(200);
    socket.write(Buffer.from(PNG));
    expect(await done).toBe(404);
    const rows = await w.t.db
      .select()
      .from(schema.attachment)
      .where(eq(schema.attachment.uploaderId, u.userId));
    expect(rows).toHaveLength(0);
  });
});

describe.skipIf(!reachable)("test 12: health, instance status, widget config", () => {
  let w: World;
  beforeAll(async () => {
    w = await createWorld();
    await seedComments(w);
  });
  afterAll(() => w?.t.close());

  const health = async (t: World["t"]) => {
    const res = await t.request("/api/health");
    return { status: res.status, body: healthResponseSchema.parse(await res.json()) };
  };

  it("/api/health reports storage and stays 200 when storage is broken or off", async () => {
    expect(await health(w.t)).toMatchObject({ status: 200, body: { status: "ok", storage: "ok" } });
    const broken = createLocalStorage("/nonexistent/overmark-health");
    await broken.check();
    expect(await health(w.t.rebuild({ storage: broken }))).toMatchObject({
      status: 200,
      body: { status: "ok", storage: "error" },
    });
    expect(await health(w.t.rebuild({ storage: createOffStorage() }))).toMatchObject({
      status: 200,
      body: { status: "ok", storage: "off" },
    });
  });

  it("/instance/settings shows driver, state, location and the usage of attached files", async () => {
    const before = await w.call(w.users.root, "GET", "/instance/settings");
    const s0 = ((await before.json()) as InstanceSettingsResponse).status.storage;
    expect(s0).toMatchObject({
      driver: "local",
      state: "ok",
      error: null,
      usage: { files: 0, bytes: 0 },
    });
    expect(s0.location).toBe((w.t.storage as ReturnType<typeof createLocalStorage>).root);
    expect(Date.parse(s0.checkedAt ?? "")).toBeGreaterThan(0);
    const uploadId = await uploadImage(w, w.users.rep, w.P1, PNG);
    await uploadImage(w, w.users.rep, w.P1, PNG); // pending: not counted
    await postComment(w, w.users.rep, w.P1, {
      body: "with shot",
      url: `${SHOP}/u`,
      screenshot: { uploadId },
    });
    const [row] = await w.t.db
      .select({ size: schema.attachment.size })
      .from(schema.attachment)
      .where(eq(schema.attachment.id, uploadId));
    const after = (
      (await (
        await w.call(w.users.root, "GET", "/instance/settings")
      ).json()) as InstanceSettingsResponse
    ).status.storage;
    expect(after.usage).toEqual({ files: 1, bytes: row?.size });
    const off = w.t.rebuild({ storage: createOffStorage() });
    const offRes = await off.request("/api/v1/instance/settings", {
      headers: { cookie: w.users.root.cookie },
    });
    expect(((await offRes.json()) as InstanceSettingsResponse).status.storage).toMatchObject({
      driver: "off",
      state: "off",
      location: null,
    });
    // Admin only.
    expect((await w.call(w.users.owner, "GET", "/instance/settings")).status).toBe(403);
  });
});

describe.skipIf(!reachable)("test 14: migrations 0010 and 0011", () => {
  it("apply over a populated database; the trigger tombstones cascaded rows; checks hold", async () => {
    const { migrationsFolder } = resolvePaths();
    const t = await createTestApp({ migrate: false });
    const dir = mkdtempSync(join(tmpdir(), "overmark-mig-"));
    try {
      cpSync(migrationsFolder, dir, { recursive: true });
      const journalPath = join(dir, "meta", "_journal.json");
      const journal = JSON.parse(readFileSync(journalPath, "utf8")) as {
        entries: { tag: string }[];
      };
      const upTo = journal.entries.findIndex((e) => e.tag === "0010_attachments");
      expect(upTo).toBeGreaterThan(0);
      writeFileSync(
        journalPath,
        JSON.stringify({ ...journal, entries: journal.entries.slice(0, upTo) }),
      );
      await migrate(t.url, dir);
      const sql = t.db.$client;
      await sql`insert into organization (id, name, slug, created_at) values ('o1', 'O', 'o1', now())`;
      await sql`insert into project (id, organization_id, name, public_key) values ('p1', 'o1', 'P', 'pk_0123456789abcdef')`;
      await sql`insert into comment (id, project_id, author_type, author_id, author_name, body, url, url_path) values ('c1', 'p1', 'user', 'u1', 'U', 'b', 'https://a.test/', '/')`;
      const { applied } = await migrate(t.url, migrationsFolder);
      expect(applied.slice(0, 2)).toEqual(["0010_attachments", "0011_attachment_triggers"]);
      const insert = (id: string, comment: string | null, over: Record<string, unknown> = {}) => ({
        id,
        project_id: "p1",
        comment_id: comment,
        kind: "screenshot",
        storage_key: `screenshots/o1/p1/${id}.png`,
        content_type: "image/png",
        width: 32,
        height: 32,
        size: 100,
        sha256: "x",
        uploader_type: "user",
        uploader_id: "u1",
        expires_at: comment === null ? new Date(Date.now() + 3600_000).toISOString() : null,
        ...over,
      });
      await sql`insert into attachment ${sql(insert("a1", "c1"))}`;
      await sql`insert into attachment ${sql(insert("a2", null))}`;
      // One screenshot per comment; pending ⇔ expires_at; no SVG; dimensions and pixels.
      await expect(sql`insert into attachment ${sql(insert("a3", "c1"))}`).rejects.toThrow(
        /attachment_comment_screenshot_idx/,
      );
      await expect(
        sql`insert into attachment ${sql(insert("a4", null, { expires_at: null }))}`,
      ).rejects.toThrow(/attachment_pending/);
      await expect(
        sql`insert into attachment ${sql(insert("a5", null, { content_type: "image/svg+xml" }))}`,
      ).rejects.toThrow(/attachment_content_type/);
      await expect(
        sql`insert into attachment ${sql(insert("a6", null, { width: 4096, height: 4096 }))}`,
      ).rejects.toThrow(/attachment_dimensions/);
      await expect(
        sql`insert into attachment ${sql(insert("a7", null, { size: 2_097_153 }))}`,
      ).rejects.toThrow(/attachment_size/);
      // A project delete cascades to both rows and tombstones both keys in one statement.
      await sql`delete from project where id = 'p1'`;
      const tomb = await sql<
        { storage_key: string }[]
      >`select storage_key from storage_deletion order by 1`;
      expect(tomb.map((r) => r.storage_key)).toEqual([
        "screenshots/o1/p1/a1.png",
        "screenshots/o1/p1/a2.png",
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
      await t.close();
    }
  });

  it("drizzle-kit generate reports no pending schema change", () => {
    const dbDir = join(import.meta.dirname, "..", "..", "..", "..", "..", "packages", "db");
    const out = execFileSync(join(dbDir, "node_modules", ".bin", "drizzle-kit"), ["generate"], {
      cwd: dbDir,
      env: { ...process.env, DATABASE_URL: "postgres://unused@localhost/unused" },
      stdio: "pipe",
    }).toString();
    expect(out).toMatch(/No schema changes, nothing to migrate/);
  }, 60_000);
});
