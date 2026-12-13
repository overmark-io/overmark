import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestApp, type TestApp } from "../../test/harness";
import { insertProject, userCaller } from "../../test/helpers";
import { databaseReachable } from "../../test-db";
import * as organizations from "../organizations";

// Part A test 1: migration 0004 applies (the harness migrates) and every check refuses a bad
// row, so a bug in a service cannot store what the API would refuse.

const reachable = await databaseReachable();

describe.skipIf(!reachable)("comment tables: check constraints", () => {
  let t: TestApp;
  let projectId: string;
  beforeAll(async () => {
    t = await createTestApp({ openSignup: true });
    const owner = await t.user("owner@x.test");
    const org = await organizations.create(
      t.db,
      userCaller(owner.userId),
      { name: "O" },
      owner.userId,
    );
    projectId = await insertProject(t.db, org.id);
  });
  afterAll(() => t?.close());

  let n = 0;
  const insertComment = (overrides: Record<string, unknown> = {}) => {
    const row: Record<string, unknown> = {
      id: `c${++n}`,
      project_id: projectId,
      author_type: "user",
      author_id: "u1",
      author_name: "U",
      body: "hello",
      url: "https://a.test/",
      url_path: "/",
      ...overrides,
    };
    const cols = Object.keys(row);
    return t.db.$client.unsafe(
      `insert into comment (${cols.map((c) => `"${c}"`).join(", ")}) values (${cols.map((_, i) => `$${i + 1}`).join(", ")})`,
      Object.values(row) as never[],
    );
  };
  const refused = (constraint: string) =>
    expect.objectContaining({ code: "23514", constraint_name: constraint });

  it("accepts a minimal valid row", async () => {
    await expect(insertComment()).resolves.toBeDefined();
  });

  it.each([
    ["status", { status: "closed" }, "comment_status"],
    ["author type", { author_type: "robot" }, "comment_author_type"],
    ["empty author name", { author_name: "" }, "comment_author_name_length"],
    ["empty body", { body: "" }, "comment_body_length"],
    ["body over 10 000", { body: "x".repeat(10_001) }, "comment_body_length"],
    ["resolved without the trio", { status: "resolved" }, "comment_resolved"],
    [
      "half the resolved trio",
      {
        status: "resolved",
        resolved_at: "2026-11-16T10:00:00Z",
        resolved_by_type: "user",
        resolved_by_id: "u",
      },
      "comment_resolved",
    ],
    [
      "resolved_at while open",
      {
        resolved_at: "2026-11-16T10:00:00Z",
        resolved_by_type: "user",
        resolved_by_id: "u",
        resolved_by_name: "U",
      },
      "comment_resolved",
    ],
    [
      "resolver type",
      {
        status: "resolved",
        resolved_at: "2026-11-16T10:00:00Z",
        resolved_by_type: "robot",
        resolved_by_id: "u",
        resolved_by_name: "U",
      },
      "comment_resolved_by_type",
    ],
    ["url over 2048", { url: "x".repeat(2049) }, "comment_url_length"],
    ["page title over 300", { page_title: "x".repeat(301) }, "comment_page_title_length"],
    ["half an anchor", { selector: "#a" }, "comment_anchor"],
    [
      "anchor offset outside 0–1",
      { selector: "#a", xpath: "/a", text_snippet: "a", offset_x: 1.5, offset_y: 0 },
      "comment_anchor",
    ],
    ["half a viewport", { viewport_w: 100 }, "comment_viewport"],
    ["console logs not an array", { console_logs: "{}" }, "comment_console_logs"],
    ["metadata not an object", { metadata: "[]" }, "comment_metadata"],
    ["reply count over 200", { reply_count: 201 }, "comment_reply_count"],
  ])("refuses %s", async (_, overrides, constraint) => {
    await expect(insertComment(overrides)).rejects.toEqual(refused(constraint));
  });

  it("accepts a resolved row with the full trio", async () => {
    await expect(
      insertComment({
        status: "resolved",
        resolved_at: "2026-11-16T10:00:00Z",
        resolved_by_type: "api_key",
        resolved_by_id: "k",
        resolved_by_name: "Claude",
      }),
    ).resolves.toBeDefined();
  });

  it("replies, followers, read rows and mentions check their types, reasons and lengths", async () => {
    await insertComment({ id: "parent" });
    const sql = t.db.$client;
    await expect(
      sql`insert into comment_reply (id, comment_id, author_type, author_id, author_name, body) values ('r1', 'parent', 'user', 'u', 'U', '')`,
    ).rejects.toEqual(refused("comment_reply_body_length"));
    await expect(
      sql`insert into comment_reply (id, comment_id, author_type, author_id, author_name, body) values ('r1', 'parent', 'system', 'u', 'U', 'x')`,
    ).rejects.toEqual(refused("comment_reply_author_type"));
    await expect(
      sql`insert into comment_follower (comment_id, person_type, person_id, reason) values ('parent', 'api_key', 'k', 'manual')`,
    ).rejects.toEqual(refused("comment_follower_person_type"));
    await expect(
      sql`insert into comment_follower (comment_id, person_type, person_id, reason) values ('parent', 'user', 'u', 'bored')`,
    ).rejects.toEqual(refused("comment_follower_reason"));
    await expect(
      sql`insert into comment_read (comment_id, person_type, person_id, last_read_at) values ('parent', 'api_key', 'k', now())`,
    ).rejects.toEqual(refused("comment_read_person_type"));
    await expect(
      sql`insert into mention (id, comment_id, person_type, person_id) values ('m1', 'parent', 'api_key', 'k')`,
    ).rejects.toEqual(refused("mention_person_type"));
  });

  it("deleting a comment cascades to replies, followers, read rows and mentions", async () => {
    const sql = t.db.$client;
    await insertComment({ id: "doomed" });
    await sql`insert into comment_reply (id, comment_id, author_type, author_id, author_name, body) values ('dr', 'doomed', 'user', 'u', 'U', 'x')`;
    await sql`insert into comment_follower (comment_id, person_type, person_id, reason) values ('doomed', 'user', 'u', 'author')`;
    await sql`insert into comment_read (comment_id, person_type, person_id, last_read_at) values ('doomed', 'user', 'u', now())`;
    await sql`insert into mention (id, comment_id, reply_id, person_type, person_id) values ('dm', 'doomed', 'dr', 'user', 'u')`;
    await sql`delete from comment where id = 'doomed'`;
    for (const table of ["comment_reply", "comment_follower", "comment_read", "mention"]) {
      const [row] = await sql.unsafe(
        `select count(*)::int as n from ${table} where comment_id = 'doomed'`,
      );
      expect(row?.n).toBe(0);
    }
  });
});
