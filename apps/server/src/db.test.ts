import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { migrate, migrationFailureHint, readMigrationJournal } from "@overmark/db";
import { healthResponseSchema } from "@overmark/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { resolvePaths } from "./paths";
import { createTestApp, type TestApp } from "./test/harness";
import { databaseReachable } from "./test-db";

const reachable = await databaseReachable();
const serverDir = join(import.meta.dirname, "..");

describe.skipIf(!reachable)("migrations on an empty database", () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await createTestApp({ migrate: false });
  });
  afterAll(() => t?.close());

  it("apply every migration, after which health is ok", async () => {
    const { migrationsFolder } = resolvePaths();
    const { applied } = await migrate(t.url, migrationsFolder);
    expect(applied).toEqual(readMigrationJournal(migrationsFolder).map((m) => m.tag));
    const res = await t.request("/api/health");
    expect(res.status).toBe(200);
    expect(healthResponseSchema.parse(await res.json()).status).toBe("ok");
  });

  it("create every table of the design", async () => {
    const rows = await t.db.$client<{ table_name: string }[]>`
      select table_name from information_schema.tables where table_schema = 'public' order by 1`;
    expect(rows.map((r) => r.table_name)).toEqual(
      [
        "account",
        "apikey",
        "attachment",
        "audit_log",
        "billing_trial",
        "billing_event",
        "billing_notice",
        "organization_billing",
        "two_factor",
        "branding",
        "checkout_consent",
        "comment",
        "comment_follower",
        "comment_read",
        "comment_reply",
        "email_outbox",
        "guest_email_request",
        "instance_setting",
        "invitation",
        "invite",
        "member",
        "member_invite",
        "mention",
        "notification_item",
        "notification_preference",
        "organization",
        "project",
        "project_guest",
        "project_member",
        "rate_limit",
        "session",
        "storage_deletion",
        "user",
        "verification",
        "webhook_delivery",
        "webhook_endpoint",
        "widget_origin_seen",
        "widget_session",
      ].sort(),
    );
  });

  it("create both hand-written member indexes", async () => {
    const rows = await t.db.$client<{ indexname: string; indexdef: string }[]>`
      select indexname, indexdef from pg_indexes
      where tablename = 'member' and indexname in ('member_org_user_idx', 'member_one_owner_idx')
      order by indexname`;
    expect(rows).toHaveLength(2);
    expect(rows[0]?.indexdef).toMatch(
      /UNIQUE INDEX member_one_owner_idx .*\(organization_id\) WHERE \(role = 'owner'::text\)/,
    );
    expect(rows[1]?.indexdef).toMatch(
      /UNIQUE INDEX member_org_user_idx .*\(organization_id, user_id\)/,
    );
  });

  it("refuse a member role other than owner or admin (L9)", async () => {
    await t.db.$client`insert into "user" (id, name, email) values ('u1', 'U', 'u1@x.test')`;
    await t.db
      .$client`insert into organization (id, name, slug, created_at) values ('o1', 'O', 'o1', now())`;
    await expect(
      t.db
        .$client`insert into member (id, organization_id, user_id, created_at) values ('m1', 'o1', 'u1', now())`,
    ).rejects.toMatchObject({ code: "23514", constraint_name: "member_role_check" });
    await t.db
      .$client`insert into member (id, organization_id, user_id, role, created_at) values ('m1', 'o1', 'u1', 'admin', now())`;
  });
});

describe.skipIf(!reachable)("migration 0002 on a database with a member row it refuses", () => {
  it("fails and names the fix", async () => {
    const { cpSync, mkdtempSync: mk, writeFileSync } = await import("node:fs");
    const { migrationsFolder } = resolvePaths();
    const t = await createTestApp({ migrate: false });
    const dir = mk(join(tmpdir(), "overmark-mig-"));
    try {
      // Up to 0001 only: a copy of the folder whose journal stops there.
      cpSync(migrationsFolder, dir, { recursive: true });
      const journalPath = join(dir, "meta", "_journal.json");
      const journal = JSON.parse(readFileSync(journalPath, "utf8")) as { entries: unknown[] };
      writeFileSync(
        journalPath,
        JSON.stringify({ ...journal, entries: journal.entries.slice(0, 2) }),
      );
      await migrate(t.url, dir);
      await t.db.$client`insert into "user" (id, name, email) values ('u1', 'U', 'u1@x.test')`;
      await t.db
        .$client`insert into organization (id, name, slug, created_at) values ('o1', 'O', 'o1', now())`;
      await t.db
        .$client`insert into member (id, organization_id, user_id, created_at) values ('m1', 'o1', 'u1', now())`;
      const error = await migrate(t.url, migrationsFolder).then(
        () => null,
        (e: unknown) => e,
      );
      expect(error).not.toBeNull();
      const hint = migrationFailureHint(error);
      expect(hint).toMatch(/role other than owner or admin/);
      expect(hint).toMatch(/UPDATE member SET role = 'admin'/);
      // Following the hint fixes it.
      await t.db.$client`UPDATE member SET role = 'admin' WHERE role NOT IN ('owner', 'admin')`;
      // 0002 and every later migration, not 0000 or 0001 again.
      const { applied } = await migrate(t.url, migrationsFolder);
      expect(applied).toEqual(
        readMigrationJournal(migrationsFolder)
          .slice(2)
          .map((m) => m.tag),
      );
      expect(applied[0]).toBe("0002_member_role_check");
    } finally {
      rmSync(dir, { recursive: true, force: true });
      await t.close();
    }
  });
});

describe.skipIf(!reachable)("migration 0007 (widget_session) on a populated database", () => {
  it("applies over users, sessions and projects, and its checks hold", async () => {
    const { cpSync, mkdtempSync: mk, writeFileSync } = await import("node:fs");
    const { migrationsFolder } = resolvePaths();
    const t = await createTestApp({ migrate: false });
    const dir = mk(join(tmpdir(), "overmark-mig-"));
    try {
      cpSync(migrationsFolder, dir, { recursive: true });
      const journalPath = join(dir, "meta", "_journal.json");
      const journal = JSON.parse(readFileSync(journalPath, "utf8")) as {
        entries: { tag: string }[];
      };
      const upTo = journal.entries.findIndex((e) => e.tag === "0007_widget_session");
      expect(upTo).toBeGreaterThan(0);
      writeFileSync(
        journalPath,
        JSON.stringify({ ...journal, entries: journal.entries.slice(0, upTo) }),
      );
      await migrate(t.url, dir);
      const sql = t.db.$client;
      await sql`insert into "user" (id, name, email) values ('u1', 'U', 'u1@x.test')`;
      await sql`insert into session (id, expires_at, token, updated_at, user_id) values ('s1', now() + interval '1 day', 'tok', now(), 'u1')`;
      await sql`insert into organization (id, name, slug, created_at) values ('o1', 'O', 'o1', now())`;
      await sql`insert into project (id, organization_id, name, public_key) values ('p1', 'o1', 'P', 'pk_0123456789abcdef')`;
      const { applied } = await migrate(t.url, migrationsFolder);
      expect(applied[0]).toBe("0007_widget_session");
      await sql`insert into widget_session (id, user_id, auth_session_id, project_id, origin, code_hash, code_expires_at, expires_at) values ('w1', 'u1', 's1', 'p1', 'https://a.test', 'c', now(), now())`;
      await sql`insert into widget_session (id, user_id, auth_session_id, project_id, origin, token_hash, expires_at) values ('w2', 'u1', 's1', 'p1', 'https://a.test', 't', now())`;
      // Neither, both, a code without its expiry, an empty origin.
      await expect(
        sql`insert into widget_session (id, user_id, auth_session_id, project_id, origin, expires_at) values ('w3', 'u1', 's1', 'p1', 'https://a.test', now())`,
      ).rejects.toThrow(/widget_session_state/);
      await expect(
        sql`insert into widget_session (id, user_id, auth_session_id, project_id, origin, code_hash, code_expires_at, token_hash, expires_at) values ('w4', 'u1', 's1', 'p1', 'https://a.test', 'c2', now(), 't2', now())`,
      ).rejects.toThrow(/widget_session_state/);
      await expect(
        sql`insert into widget_session (id, user_id, auth_session_id, project_id, origin, code_hash, expires_at) values ('w5', 'u1', 's1', 'p1', 'https://a.test', 'c3', now())`,
      ).rejects.toThrow(/widget_session_state/);
      await expect(
        sql`insert into widget_session (id, user_id, auth_session_id, project_id, origin, token_hash, expires_at) values ('w6', 'u1', 's1', 'p1', '', 't3', now())`,
      ).rejects.toThrow(/widget_session_origin_length/);
      // Ending the dashboard session ends its widget sessions.
      await sql`delete from session where id = 's1'`;
      expect(await sql`select id from widget_session`).toHaveLength(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
      await t.close();
    }
  });
});

describe.skipIf(!reachable)("migrations 0012/0013 (notifications)", () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(() => t?.close());

  it("hold the branding logo, preference, guest email and outbox checks", async () => {
    const sql = t.db.$client;
    await sql`insert into "user" (id, name, email) values ('u1', 'U', 'u1@x.test')`;
    await sql`insert into organization (id, name, slug, created_at) values ('o1', 'O', 'o1', now())`;
    await sql`insert into project (id, organization_id, name, public_key) values ('p1', 'o1', 'P', 'pk_0123456789abcdef')`;
    // Logo columns: all or none, known types, sides and size in range.
    await expect(
      sql`insert into branding (id, organization_id, logo_storage_key) values ('b0', 'o1', 'logos/o1/x.png')`,
    ).rejects.toThrow(/branding_logo/);
    await expect(
      sql`insert into branding (id, organization_id, logo_storage_key, logo_id, logo_content_type, logo_width, logo_height, logo_size, logo_sha256) values ('b0', 'o1', 'logos/o1/x.svg', 'x', 'image/svg+xml', 32, 32, 10, 'h')`,
    ).rejects.toThrow(/branding_logo/);
    await expect(
      sql`insert into branding (id, organization_id, logo_storage_key, logo_id, logo_content_type, logo_width, logo_height, logo_size, logo_sha256) values ('b0', 'o1', 'logos/o1/x.png', 'x', 'image/png', 2049, 32, 10, 'h')`,
    ).rejects.toThrow(/branding_logo/);
    await sql`insert into branding (id, organization_id, logo_storage_key, logo_id, logo_content_type, logo_width, logo_height, logo_size, logo_sha256) values ('b1', 'o1', 'logos/o1/x.png', 'x', 'image/png', 32, 32, 10, 'h')`;
    // The trigger: replacing and deleting tombstone the old key, in the same transaction.
    await sql`update branding set logo_storage_key = 'logos/o1/y.png', logo_id = 'y' where id = 'b1'`;
    expect((await sql`select storage_key from storage_deletion`).map((r) => r.storage_key)).toEqual(
      ["logos/o1/x.png"],
    );
    await sql`update branding set brand_name = 'B' where id = 'b1'`;
    expect(await sql`select 1 from storage_deletion`).toHaveLength(1);
    await sql`delete from organization where id = 'o1'`;
    expect(
      (await sql`select storage_key from storage_deletion order by 1`).map((r) => r.storage_key),
    ).toEqual(["logos/o1/x.png", "logos/o1/y.png"]);
    // Preferences: one row per (user, event, project), project only for new_comment.
    await sql`insert into notification_preference (id, user_id, event, enabled) values ('n1', 'u1', 'all', false)`;
    await expect(
      sql`insert into notification_preference (id, user_id, event, enabled) values ('n2', 'u1', 'all', true)`,
    ).rejects.toThrow(/notification_preference_unique/);
    await expect(
      sql`insert into notification_preference (id, user_id, event, enabled) values ('n3', 'u1', 'digest', true)`,
    ).rejects.toThrow(/notification_preference_event/);
    // The outbox takes `skipped`.
    await sql`insert into email_outbox (id, template, to_email, payload, status) values ('e1', 'notification', 'a@x.test', '{}', 'skipped')`;
    await expect(
      sql`insert into email_outbox (id, template, to_email, payload, status) values ('e2', 'x', 'a@x.test', '{}', 'lost')`,
    ).rejects.toThrow(/email_outbox_status/);
  });
});

describe.skipIf(!reachable)("migration 0014 (webhooks)", () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(() => t?.close());

  it("hold the endpoint and delivery checks, and cascade from the project", async () => {
    const sql = t.db.$client;
    await sql`insert into organization (id, name, slug, created_at) values ('o1', 'O', 'o1', now())`;
    await sql`insert into project (id, organization_id, name, public_key) values ('p1', 'o1', 'P', 'pk_0123456789abcdef')`;
    const endpoint = (id: string, extra = "", values = "") =>
      sql.unsafe(
        `insert into webhook_endpoint (id, project_id, url, events, secret_enc, secret_start${extra}) values ('${id}', 'p1', 'https://x.test/h', array['comment.created'], 'v1.a.b.c', 'whsec_abcdef'${values})`,
      );
    await endpoint("w1");
    await expect(
      sql`insert into webhook_endpoint (id, project_id, url, events, secret_enc, secret_start) values ('w2', 'p1', 'https://x.test', array['comment.mentioned'], 'v1', 'whsec_')`,
    ).rejects.toThrow(/webhook_endpoint_events/);
    await expect(
      sql`insert into webhook_endpoint (id, project_id, url, events, secret_enc, secret_start) values ('w2', 'p1', 'https://x.test', '{}', 'v1', 'whsec_')`,
    ).rejects.toThrow(/webhook_endpoint_events/);
    await expect(endpoint("w3", ", enabled", ", false")).rejects.toThrow(
      /webhook_endpoint_disabled/,
    );
    await expect(endpoint("w4", ", disabled_reason", ", 'manual'")).rejects.toThrow(
      /webhook_endpoint_disabled/,
    );
    await endpoint("w5", ", enabled, disabled_reason, disabled_at", ", false, 'gone', now()");
    await expect(endpoint("w6", ", previous_secret_enc", ", 'v1.x'")).rejects.toThrow(
      /webhook_endpoint_previous_secret/,
    );
    const delivery = (id: string, type: string, status = "pending") =>
      sql`insert into webhook_delivery (id, message_id, endpoint_id, project_id, event_type, payload, status) values (${id}, 'msg_1', 'w1', 'p1', ${type}, '{}', ${status})`;
    await delivery("d1", "comment.created");
    await delivery("d2", "webhook.test");
    await expect(delivery("d3", "comment.mentioned")).rejects.toThrow(
      /webhook_delivery_event_type/,
    );
    await expect(delivery("d4", "comment.created", "lost")).rejects.toThrow(
      /webhook_delivery_status/,
    );
    await sql`delete from project where id = 'p1'`;
    expect(await sql`select 1 from webhook_endpoint`).toHaveLength(0);
    expect(await sql`select 1 from webhook_delivery`).toHaveLength(0);
  });
});

describe("auth-schema.ts", () => {
  it("matches what the Better Auth CLI generates from the current plugins", () => {
    const dir = mkdtempSync(join(tmpdir(), "overmark-auth-schema-"));
    try {
      const output = join(dir, "auth-schema.ts");
      execFileSync(
        join(serverDir, "node_modules", ".bin", "auth"),
        [
          "generate",
          "--config",
          "./auth.cli.ts",
          "--output",
          output,
          "--adapter",
          "drizzle",
          "--dialect",
          "postgresql",
          "-y",
        ],
        { cwd: serverDir, stdio: "pipe", env: { ...process.env, NODE_ENV: "test" } },
      );
      const committed = readFileSync(
        join(serverDir, "..", "..", "packages", "db", "src", "auth-schema.ts"),
      );
      expect(readFileSync(output).equals(committed)).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);
});
