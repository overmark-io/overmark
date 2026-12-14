import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { schema } from "@overmark/db";
import type { CommentContext, CommentSummary, McpProject } from "@overmark/shared/mcp";
import { MCP_LIMITS } from "@overmark/shared/mcp";
import { eq, inArray, sql } from "drizzle-orm";
import pino from "pino";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPlans } from "../plans";
import * as apiKeys from "../services/api-keys";
import { createOffStorage } from "../storage/off";
import { billingEnv } from "../test/cloud";
import { TEST_ORIGIN, TEST_RATE_LIMITS } from "../test/harness";
import { userCaller } from "../test/helpers";
import { makePng } from "../test/images";
import { recordingTransport } from "../test/notify";
import {
  COMMENT_DOMAINS,
  createWorld,
  mentionOf,
  postComment,
  recordEvents,
  type SeededComments,
  seedComments,
  uploadImage,
  userRef,
  type World,
} from "../test/world";
import { databaseReachable } from "../test-db";

// MCP design §6.2: the SDK's own client over Streamable HTTP against the real `/mcp` route
// (`app.request` as its fetch, no port), M1–M12.

const reachable = await databaseReachable();

type ToolResult = {
  isError?: boolean;
  content: ({ type: "text"; text: string } | { type: "image"; data: string; mimeType: string })[];
  structuredContent?: Record<string, unknown>;
};

describe.skipIf(!reachable)("MCP server", () => {
  let w: World;
  let s: SeededComments;
  const logs: Record<string, unknown>[] = [];
  const clients: Client[] = [];
  const seenVersions: string[] = [];

  /** fetch for the SDK client: through the app, or through a rebuilt one. */
  const fetchVia =
    (t: () => World["t"]) =>
    (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      const req = new Request(input, init);
      seenVersions.push(req.headers.get("mcp-protocol-version") ?? "");
      return t().request(req.url, {
        method: req.method,
        headers: req.headers,
        body: req.method === "GET" || req.method === "HEAD" ? undefined : req.body,
        duplex: "half",
      } as RequestInit);
    };

  async function connect(
    key: string,
    opts: { protocolVersion?: string; modern?: boolean; via?: () => World["t"] } = {},
  ) {
    const client = new Client(
      { name: "overmark-test", version: "1.0.0" },
      opts.modern ? { versionNegotiation: { mode: { pin: "2026-07-28" } } } : {},
    );
    const transport = new StreamableHTTPClientTransport(new URL(`${TEST_ORIGIN}/mcp`), {
      fetch: fetchVia(opts.via ?? (() => w.t)),
      requestInit: { headers: { authorization: `Bearer ${key}` } },
      ...(opts.protocolVersion ? { protocolVersion: opts.protocolVersion } : {}),
    });
    await client.connect(transport);
    clients.push(client);
    return client;
  }

  async function call(client: Client, name: string, args: Record<string, unknown> = {}) {
    return (await client.callTool({ name, arguments: args })) as ToolResult;
  }

  /** The structured result of a call that must succeed; its text block is the same JSON. */
  async function ok<T>(client: Client, name: string, args: Record<string, unknown> = {}) {
    const r = await call(client, name, args);
    if (r.isError) throw new Error(`${name} failed: ${JSON.stringify(r.structuredContent)}`);
    const text = r.content.find((c) => c.type === "text");
    expect(JSON.parse((text as { text: string }).text)).toEqual(r.structuredContent);
    return r.structuredContent as T;
  }

  async function fails(client: Client, name: string, args: Record<string, unknown> = {}) {
    const r = await call(client, name, args);
    expect(r.isError).toBe(true);
    return (r.structuredContent as { error: { code: string; message: string; details?: unknown } })
      .error;
  }

  /** A raw POST to /mcp. */
  const post = (headers: Record<string, string>, body: unknown = initialize()) =>
    w.t.request("/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        ...headers,
      },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });

  let rw: Client;
  let ro: Client;

  beforeAll(async () => {
    const logger = pino(
      { level: "info" },
      { write: (line: string) => logs.push(JSON.parse(line) as Record<string, unknown>) },
    );
    w = await createWorld({ logger });
    s = await seedComments(w);
    rw = await connect(w.keys.rw);
    ro = await connect(w.keys.ro);
  }, 60_000);

  afterAll(async () => {
    for (const c of clients) await c.close().catch(() => {});
    await w?.t.close();
  });

  it("Cloud read-only applies to every MCP mutation without disabling reads", async () => {
    const cloud = w.t.rebuild({ env: billingEnv });
    await w.t.db
      .insert(schema.organizationBilling)
      .values({ organizationId: w.O1, status: "ended" });
    try {
      const client = await connect(w.keys.rw, { via: () => cloud });
      await ok(client, "get_comment", { commentId: s.rep });
      for (const [name, args] of [
        ["reply_to_comment", { body: "Reply" }],
        ["update_comment_status", { status: "resolved" }],
        ["assign_comment", { assigneeId: null }],
      ] as const) {
        expect(await fails(client, name, { commentId: s.rep, ...args })).toMatchObject({
          code: "subscription_required",
          details: { reason: "no_plan" },
        });
      }
    } finally {
      await w.t.db
        .delete(schema.organizationBilling)
        .where(eq(schema.organizationBilling.organizationId, w.O1));
    }
  });

  describe("M1 initialize and tools/list", () => {
    it("a read-write key sees seven tools, a read-only key the four read tools", async () => {
      const all = (await rw.listTools()).tools.map((t) => t.name);
      expect(all).toHaveLength(7);
      const read = (await ro.listTools()).tools.map((t) => t.name);
      expect(read.sort()).toEqual(["get_comment", "list_comments", "list_people", "list_projects"]);
      expect(rw.getInstructions()).toContain("list_comments");
      expect(rw.getServerVersion()?.name).toBe("overmark");
    });

    it("works on every protocol version the SDK client speaks", async () => {
      for (const v of ["2025-03-26", "2025-06-18", "2025-11-25"]) {
        const c = await connect(w.keys.ro, { protocolVersion: v });
        expect((await c.listTools()).tools).toHaveLength(4);
      }
    });

    it("serves the 2026-07-28 per-request era too", async () => {
      seenVersions.length = 0;
      const c = await connect(w.keys.rw, { modern: true });
      expect((await c.listTools()).tools).toHaveLength(7);
      expect(seenVersions.at(-1)).toBe("2026-07-28");
      const { projects } = await ok<{ projects: McpProject[] }>(c, "list_projects");
      expect(projects).toHaveLength(2);
      expect((await fails(c, "get_comment", { commentId: s.x1 })).code).toBe("not_found");
    });

    it("answers JSON, never an SSE stream, with no-store", async () => {
      const res = await post({ authorization: `Bearer ${w.keys.rw}` });
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toMatch(/^application\/json/);
      expect(res.headers.get("cache-control")).toBe("no-store");
      expect(res.headers.get("access-control-allow-origin")).toBeNull();
    });
  });

  describe("M2 list_projects", () => {
    it("a list too large for the output cap is cut, with projectsOmitted (review S1)", async () => {
      const domains = Array.from({ length: 50 }, (_, i) => `d${i}-${"x".repeat(50)}.example.com`);
      const extra: string[] = [];
      for (let i = 0; i < 30; i++) {
        const [row] = await w.t.db
          .insert(schema.project)
          .values({
            id: `mcps1${String(i).padStart(3, "0")}`,
            organizationId: w.O1,
            name: `S1 project ${i}`,
            publicKey: `pk_mcps1_${i}`,
            allowedDomains: domains,
          })
          .returning({ id: schema.project.id });
        extra.push((row as { id: string }).id);
      }
      try {
        const r = await call(rw, "list_projects");
        expect(r.isError).toBeFalsy();
        const text = r.content.find((b) => b.type === "text") as { text: string };
        expect(text.text.length).toBeLessThanOrEqual(MCP_LIMITS.outputChars);
        const got = r.structuredContent as { projects: McpProject[]; projectsOmitted?: number };
        expect(got.projectsOmitted).toBeGreaterThan(0);
      } finally {
        await w.t.db.delete(schema.project).where(inArray(schema.project.id, extra));
      }
    });

    it("a key sees its organization's projects with REST's counts", async () => {
      const { projects } = await ok<{ projects: McpProject[] }>(rw, "list_projects");
      expect(projects.map((p) => p.name)).toEqual(["Blog", "Shop"]);
      for (const p of projects) {
        const rest = await w.call(w.keys.rw, "GET", `/projects/${p.id}/comments/counts`);
        expect(p.counts).toEqual(await rest.json());
        expect(p.organization).toEqual({ id: w.O1, name: "Org One" });
      }
      expect(projects.find((p) => p.id === w.P1)?.allowedDomains).toEqual([COMMENT_DOMAINS.P1]);
    });

    it("a project-scoped key sees only its projects", async () => {
      const c = await connect(w.keys.p2);
      const { projects } = await ok<{ projects: McpProject[] }>(c, "list_projects");
      expect(projects.map((p) => p.id)).toEqual([w.P2]);
    });
  });

  describe("M3 list_comments", () => {
    type Page = { project: { id: string }; items: CommentSummary[]; nextCursor: string | null };

    it("defaults to open and in progress; status all includes resolved", async () => {
      const resolved = await postComment(w, w.users.mod, w.P1, {
        body: "Done already",
        url: `https://${COMMENT_DOMAINS.P1}/m3`,
      });
      await w.call(w.users.mod, "PATCH", `/comments/${resolved}`, { status: "resolved" });
      const open = await ok<Page>(rw, "list_comments", { projectId: w.P1 });
      expect(open.items.map((i) => i.id)).not.toContain(resolved);
      expect(open.items.map((i) => i.id)).toContain(s.rep);
      const all = await ok<Page>(rw, "list_comments", { projectId: w.P1, status: "all" });
      expect(all.items.map((i) => i.id)).toContain(resolved);
      const only = await ok<Page>(rw, "list_comments", { projectId: w.P1, status: ["resolved"] });
      expect(only.items.map((i) => i.id)).toEqual([resolved]);
    });

    it("filters by assignee", async () => {
      await w.call(w.users.mod, "PATCH", `/comments/${s.mod}`, { assigneeId: w.users.mod.userId });
      const mine = await ok<Page>(rw, "list_comments", {
        projectId: w.P1,
        assignee: w.users.mod.userId,
      });
      expect(mine.items.map((i) => i.id)).toEqual([s.mod]);
      expect(mine.items[0]?.assignee).toEqual({ id: w.users.mod.userId, name: "Moderator" });
      const none = await ok<Page>(rw, "list_comments", { projectId: w.P1, assignee: "none" });
      expect(none.items.map((i) => i.id)).not.toContain(s.mod);
      // "me" is a user; a key is never assigned.
      const me = await ok<Page>(rw, "list_comments", { projectId: w.P1, assignee: "me" });
      expect(me.items).toEqual([]);
    });

    it("since: strictly after, an equal timestamp excluded", async () => {
      const base = await ok<Page>(rw, "list_comments", { projectId: w.P1, status: "all" });
      const newest = base.items.reduce((a, b) => (a.lastActivityAt > b.lastActivityAt ? a : b));
      const after = await ok<Page>(rw, "list_comments", {
        projectId: w.P1,
        status: "all",
        since: newest.lastActivityAt,
      });
      expect(after.items).toEqual([]);
      const before = new Date(Date.parse(newest.lastActivityAt) - 1).toISOString();
      const one = await ok<Page>(rw, "list_comments", {
        projectId: w.P1,
        status: "all",
        since: before,
      });
      expect(one.items.map((i) => i.id)).toContain(newest.id);
    });

    it("pages with cursors over 60 threads without duplicates", async () => {
      for (let i = 0; i < 60; i++) {
        await postComment(w, w.keys.rw, w.P2, {
          body: `Paged ${i}`,
          url: `https://${COMMENT_DOMAINS.P2}/paged`,
        });
      }
      const seen: string[] = [];
      let cursor: string | null = null;
      let pages = 0;
      do {
        const page: Page = await ok<Page>(rw, "list_comments", {
          projectId: w.P2,
          url: `https://${COMMENT_DOMAINS.P2}/paged`,
          limit: 25,
          ...(cursor ? { cursor } : {}),
        });
        seen.push(...page.items.map((i) => i.id));
        cursor = page.nextCursor;
        pages++;
      } while (cursor);
      expect(pages).toBe(3);
      expect(seen).toHaveLength(60);
      expect(new Set(seen).size).toBe(60);
    });

    it("a page of long threads is cut to fit the output cap and continues after the last kept (review S1)", async () => {
      const url = (i: number) =>
        `https://${COMMENT_DOMAINS.P2}/longlist?i=${i}&pad=${"q".repeat(1900)}`;
      for (let i = 0; i < 50; i++) {
        await postComment(w, w.keys.rw, w.P2, {
          body: "b".repeat(2000),
          url: url(i),
          pageTitle: "t".repeat(300),
          anchor: {
            selector: `#${"s".repeat(900)}`,
            xpath: "/html/body",
            textSnippet: "x",
            offsetX: 0.5,
            offsetY: 0.5,
          },
        });
      }
      const args = { projectId: w.P2, url: url(0), limit: 50 };
      const r = await call(rw, "list_comments", args);
      expect(r.isError).toBeFalsy();
      const text = r.content.find((b) => b.type === "text") as { text: string };
      expect(text.text.length).toBeLessThanOrEqual(MCP_LIMITS.outputChars);
      const first = r.structuredContent as Page;
      expect(first.items.length).toBeGreaterThan(0);
      expect(first.items.length).toBeLessThan(50);
      for (const item of first.items) {
        expect(item.url.length).toBeLessThanOrEqual(MCP_LIMITS.listUrlChars);
      }
      const seen = first.items.map((i) => i.id);
      let cursor = first.nextCursor;
      while (cursor) {
        const page: Page = await ok<Page>(rw, "list_comments", { ...args, cursor });
        seen.push(...page.items.map((i) => i.id));
        cursor = page.nextCursor;
      }
      expect(seen).toHaveLength(50);
      expect(new Set(seen).size).toBe(50);
    });

    it("finds the project from the URL: one, none, several", async () => {
      const one = await ok<Page>(rw, "list_comments", { url: `https://${COMMENT_DOMAINS.P1}/a` });
      expect(one.project.id).toBe(w.P1);
      expect(one.items.map((i) => i.id).sort()).toEqual([s.rep, s.guest].sort());
      const exact = await ok<Page>(rw, "list_comments", {
        url: `https://${COMMENT_DOMAINS.P1}/a?id=5`,
        match: "exact",
      });
      expect(exact.items.map((i) => i.id)).toEqual([s.guest]);

      const none = await fails(rw, "list_comments", { url: "https://nowhere.test/" });
      expect(none.code).toBe("validation");
      expect(none.message).toContain("https://nowhere.test");

      await w.t.db
        .update(schema.project)
        .set({ allowedDomains: [COMMENT_DOMAINS.P2, COMMENT_DOMAINS.P1] })
        .where(eq(schema.project.id, w.P2));
      try {
        const several = await fails(rw, "list_comments", { url: `https://${COMMENT_DOMAINS.P1}/` });
        expect(several.code).toBe("validation");
        expect(several.details).toEqual({
          projects: expect.arrayContaining([
            { id: w.P1, name: "Shop" },
            { id: w.P2, name: "Blog" },
          ]),
        });
      } finally {
        await w.t.db
          .update(schema.project)
          .set({ allowedDomains: [COMMENT_DOMAINS.P2] })
          .where(eq(schema.project.id, w.P2));
      }
    });

    it("bad arguments are a tool error the model can read, not a protocol error", async () => {
      const e = await fails(rw, "list_comments", { projectId: w.P1, limit: 500 });
      expect(e.code).toBe("validation");
      expect(e.details).toMatchObject({ issues: expect.any(Array) });
      expect((await fails(rw, "list_comments", {})).code).toBe("validation");
    });
  });

  describe("M4 get_comment", () => {
    type Got = { comment: CommentContext; replies: unknown[]; repliesOmitted: number };
    const png = makePng(200, 120);
    let withShot: string;

    beforeAll(async () => {
      const uploadId = await uploadImage(w, w.users.rep, w.P1, png);
      withShot = await postComment(w, w.users.rep, w.P1, {
        body: `Logo is blurry ${mentionOf(userRef(w.users.mod))}`,
        url: `https://${COMMENT_DOMAINS.P1}/m4?x=1`,
        pageTitle: "M4 page",
        anchor: {
          selector: "header img.logo",
          xpath: "/html/body/header/img",
          textSnippet: "Logo",
          offsetX: 0.25,
          offsetY: 0.75,
        },
        viewport: { w: 1440, h: 900, dpr: 2, scrollX: 0, scrollY: 120 },
        userAgent: "Mozilla/5.0 Test",
        consoleLogs: [
          { level: "error", message: "TypeError: x is undefined", source: "app.js:10" },
        ],
        metadata: { mode: "bug", build: 42 },
        screenshot: {
          uploadId,
          highlight: { x: 0.1, y: 0.2, w: 0.3, h: 0.1 },
          point: { x: 0.2, y: 0.25 },
        },
      });
      await w.call(w.users.mod, "POST", `/comments/${withShot}/replies`, { body: "Looking" });
    });

    it("returns the anchor, viewport, DPR, UA, console logs, metadata, replies and links", async () => {
      const r = await call(rw, "get_comment", { commentId: withShot });
      const got = r.structuredContent as Got;
      const c = got.comment;
      expect(c.project).toEqual({ id: w.P1, name: "Shop" });
      expect(c.text).toBe("Logo is blurry @Moderator");
      expect(c.body).toBe(`Logo is blurry ${mentionOf(userRef(w.users.mod))}`);
      expect(c.element).toEqual({
        selector: "header img.logo",
        xpath: "/html/body/header/img",
        textSnippet: "Logo",
        offsetX: 0.25,
        offsetY: 0.75,
      });
      expect(c.viewport).toEqual({ w: 1440, h: 900, dpr: 2, scrollX: 0, scrollY: 120 });
      expect(c.userAgent).toBe("Mozilla/5.0 Test");
      expect(c.consoleLogs).toEqual([
        { level: "error", message: "TypeError: x is undefined", source: "app.js:10" },
      ]);
      expect(c.metadata).toEqual({ mode: "bug", build: 42 });
      expect(c.page).toEqual({ url: `https://${COMMENT_DOMAINS.P1}/m4?x=1`, title: "M4 page" });
      expect(c.links.dashboard).toBe(`${TEST_ORIGIN}/c/${withShot}`);
      expect(c.links.site).toContain(`#overmark-thread=${withShot}`);
      expect(got.replies).toMatchObject([{ text: "Looking", author: { name: "Moderator" } }]);
      expect(c.screenshot).toMatchObject({
        width: 200,
        height: 120,
        contentType: "image/png",
        highlight: { x: 0.1, y: 0.2, w: 0.3, h: 0.1 },
        point: { x: 0.2, y: 0.25 },
        embedded: true,
      });
      expect(c.screenshot?.url).toMatch(new RegExp(`^${TEST_ORIGIN}/api/v1/attachments/`));

      // The image block carries the stored bytes; the text block has no base64.
      const image = r.content.find((b) => b.type === "image") as { data: string; mimeType: string };
      expect(image.mimeType).toBe("image/png");
      const served = await w.call(
        w.keys.rw,
        "GET",
        new URL(c.screenshot?.url ?? "").pathname.slice("/api/v1".length),
      );
      expect(served.status).toBe(200);
      const stored = Buffer.from(await served.arrayBuffer());
      expect(Buffer.from(image.data, "base64").equals(stored)).toBe(true);
      const text = r.content.find((b) => b.type === "text") as { text: string };
      expect(text.text).not.toContain(image.data.slice(0, 40));
      expect(r.content.map((b) => b.type)).toEqual(["text", "image"]);
    });

    it("link and none modes skip the image", async () => {
      for (const mode of ["link", "none"]) {
        const r = await call(rw, "get_comment", { commentId: withShot, screenshot: mode });
        expect(r.content.some((b) => b.type === "image")).toBe(false);
        expect((r.structuredContent as Got).comment.screenshot).toMatchObject({
          embedded: false,
          notEmbeddedReason: "not_requested",
        });
      }
    });

    it("a file over 1 MiB is linked, not embedded", async () => {
      const row = await one(
        w.t.db
          .select({ id: schema.attachment.id, size: schema.attachment.size })
          .from(schema.attachment)
          .where(eq(schema.attachment.commentId, withShot)),
      );
      await w.t.db
        .update(schema.attachment)
        .set({ size: MCP_LIMITS.screenshotEmbedBytes + 1 })
        .where(eq(schema.attachment.id, row.id));
      try {
        const r = await call(rw, "get_comment", { commentId: withShot });
        expect(r.content.some((b) => b.type === "image")).toBe(false);
        const shot = (r.structuredContent as Got).comment.screenshot;
        expect(shot).toMatchObject({ embedded: false, notEmbeddedReason: "too_large" });
        expect(shot?.url).toContain("/api/v1/attachments/");
      } finally {
        await w.t.db
          .update(schema.attachment)
          .set({ size: row.size })
          .where(eq(schema.attachment.id, row.id));
      }
    });

    it("storage off: the tool still succeeds, storage_unavailable", async () => {
      const real = w.t;
      w.t = real.rebuild({ storage: createOffStorage() });
      try {
        const c = await connect(w.keys.rw);
        const r = await call(c, "get_comment", { commentId: withShot });
        expect(r.isError).toBeFalsy();
        expect((r.structuredContent as Got).comment.screenshot).toMatchObject({
          embedded: false,
          notEmbeddedReason: "storage_unavailable",
        });
      } finally {
        w.t = real;
      }
    });

    it("over the screenshot-read budget: the thread without the image, rate_limited (review N4)", async () => {
      const t2 = w.t.rebuild({
        rateLimits: { ...TEST_RATE_LIMITS, attachmentRead: { max: 1, windowMs: 60_000 } },
      });
      const c = await connect(w.keys.rw, { via: () => t2 });
      const first = await call(c, "get_comment", { commentId: withShot });
      expect((first.structuredContent as Got).comment.screenshot?.embedded).toBe(true);
      const second = await call(c, "get_comment", { commentId: withShot });
      expect(second.isError).toBeFalsy();
      const shot = (second.structuredContent as Got).comment.screenshot;
      expect(shot).toMatchObject({ embedded: false, notEmbeddedReason: "rate_limited" });
      expect(second.content.some((b) => b.type === "image")).toBe(false);
    });

    it("a missing file: missing", async () => {
      const row = await one(
        w.t.db
          .select({ key: schema.attachment.storageKey })
          .from(schema.attachment)
          .where(eq(schema.attachment.commentId, withShot)),
      );
      const object = await w.t.storage.get(row.key);
      const bytes = new Uint8Array(await new Response(object?.body).arrayBuffer());
      await w.t.storage.delete(row.key);
      try {
        const r = await call(rw, "get_comment", { commentId: withShot });
        expect((r.structuredContent as Got).comment.screenshot).toMatchObject({
          embedded: false,
          notEmbeddedReason: "missing",
        });
      } finally {
        await w.t.storage.put(row.key, bytes, "image/png");
      }
    });
  });

  describe("M5 output cap", () => {
    it("200 replies of 10 000 characters stay within 60 000 characters", async () => {
      const id = await postComment(w, w.keys.rw, w.P2, {
        body: "Long thread",
        url: `https://${COMMENT_DOMAINS.P2}/long`,
      });
      const c = await one(
        w.t.db
          .select({ authorName: schema.comment.authorName })
          .from(schema.comment)
          .where(eq(schema.comment.id, id)),
      );
      await w.t.db.execute(sql`
        insert into comment_reply (id, comment_id, author_type, author_id, author_name, body)
        select 'r' || g || ${id}, ${id}, 'api_key', ${w.keyIds.rw}, ${c.authorName},
          repeat('w', 10000)
        from generate_series(1, 200) g`);
      const r = await call(rw, "get_comment", { commentId: id, screenshot: "none" });
      const got = r.structuredContent as { replies: unknown[]; repliesOmitted: number };
      expect(JSON.stringify(got).length).toBeLessThanOrEqual(MCP_LIMITS.outputChars);
      expect(got.repliesOmitted).toBeGreaterThanOrEqual(150);
      expect(got.replies.length + got.repliesOmitted).toBe(200);
      const text = r.content.find((b) => b.type === "text") as { text: string };
      expect(text.text.length).toBeLessThanOrEqual(MCP_LIMITS.outputChars);
    });
  });

  describe("M6 visibility", () => {
    it("another organization's comment and an unknown id give the same not_found", async () => {
      const foreign = await fails(rw, "get_comment", { commentId: s.x1 });
      const unknown = await fails(rw, "get_comment", { commentId: "doesnotexist" });
      expect(foreign).toEqual(unknown);
      expect(foreign).toEqual({
        code: "not_found",
        message: "No such comment, or this API key can't see it.",
      });
    });

    it("a key scoped to project B gets not_found on project A", async () => {
      const c = await connect(w.keys.p2);
      expect((await fails(c, "get_comment", { commentId: s.rep })).code).toBe("not_found");
      expect((await fails(c, "list_comments", { projectId: w.P1 })).code).toBe("not_found");
      expect((await fails(c, "reply_to_comment", { commentId: s.rep, body: "x" })).code).toBe(
        "not_found",
      );
      expect((await fails(c, "list_people", { projectId: w.P1 })).code).toBe("not_found");
      const none = await fails(c, "list_comments", { url: `https://${COMMENT_DOMAINS.P1}/` });
      expect(none.code).toBe("validation");
    });
  });

  describe("M7 reply_to_comment", () => {
    it("writes as the key, records the events, notifies followers, validates mentions", async () => {
      // Notification items are queued only with a mailer that really sends, for verified people.
      const real = w.t;
      await real.db.update(schema.user).set({ emailVerified: true });
      w.t = real.rebuild({
        transport: recordingTransport().transport,
        env: { NOTIFY_DIGEST_SECONDS: "0" },
      });
      try {
        const events = recordEvents(w);
        const r = await ok<{
          reply: { author: { type: string; id: string; name: string }; text: string };
          comment: { id: string; replyCount: number };
        }>(rw, "reply_to_comment", {
          commentId: s.rep,
          body: `Fixed the overlap ${mentionOf(userRef(w.users.mod))}`,
        });
        expect(r.reply.author).toEqual({ type: "api_key", id: w.keyIds.rw, name: "rw" });
        expect(r.reply.text).toBe("Fixed the overlap @Moderator");
        expect(r.comment.id).toBe(s.rep);
        expect(events.map((e) => e.type)).toEqual(["reply.created", "comment.mentioned"]);
        expect(events[0]).toMatchObject({ commentId: s.rep });

        const items = await w.t.db
          .select()
          .from(schema.notificationItem)
          .where(eq(schema.notificationItem.commentId, s.rep));
        expect(items.length).toBeGreaterThan(0);

        const thread = (await (await w.call(w.users.rep, "GET", `/comments/${s.rep}`)).json()) as {
          replies: { author: unknown }[];
        };
        expect(thread.replies.at(-1)?.author).toEqual({
          type: "api_key",
          id: w.keyIds.rw,
          name: "rw",
        });

        const bad = await fails(rw, "reply_to_comment", {
          commentId: s.rep,
          body: "Hi @[user:nobody]",
        });
        expect(bad.code).toBe("validation");
      } finally {
        w.t = real;
        await real.db.update(schema.user).set({ emailVerified: false });
      }
    });
  });

  describe("M8 status and assignment", () => {
    it("resolved by the key; assignment only to listed people; unassign", async () => {
      const r = await ok<{
        comment: { status: string; resolvedBy: { type: string; id: string } | null };
      }>(rw, "update_comment_status", { commentId: s.guest, status: "resolved" });
      expect(r.comment.status).toBe("resolved");
      expect(r.comment.resolvedBy).toEqual({ type: "api_key", id: w.keyIds.rw, name: "rw" });

      const { people } = await ok<{ people: { id: string; mention: string; type: string }[] }>(
        rw,
        "list_people",
        { projectId: w.P1, type: "user" },
      );
      const padmin = people.find((p) => p.id === w.users.padmin.userId);
      expect(padmin?.mention).toBe(`@[user:${w.users.padmin.userId}]`);
      expect(people.some((p) => p.id === w.users.rep2.userId)).toBe(false);

      const a = await ok<{ comment: { assignee: { id: string; name: string } | null } }>(
        rw,
        "assign_comment",
        { commentId: s.guest, assigneeId: w.users.padmin.userId },
      );
      expect(a.comment.assignee).toEqual({ id: w.users.padmin.userId, name: "Project Admin" });

      const refused = await fails(rw, "assign_comment", {
        commentId: s.guest,
        assigneeId: w.users.xowner.userId,
      });
      expect(refused.code).toBe("validation");

      const un = await ok<{ comment: { assignee: unknown } }>(rw, "assign_comment", {
        commentId: s.guest,
        assigneeId: null,
      });
      expect(un.comment.assignee).toBeNull();
    });
  });

  describe("M9 read-only key", () => {
    it("calling a write tool anyway is read_only and writes nothing", async () => {
      const before = await w.t.db.select().from(schema.commentReply);
      const e = await fails(ro, "reply_to_comment", { commentId: s.rep, body: "Sneaky" });
      expect(e.code).toBe("read_only");
      expect(
        (await fails(ro, "update_comment_status", { commentId: s.rep, status: "resolved" })).code,
      ).toBe("read_only");
      expect((await fails(ro, "assign_comment", { commentId: s.rep, assigneeId: null })).code).toBe(
        "read_only",
      );
      expect(await w.t.db.select().from(schema.commentReply)).toHaveLength(before.length);
      expect((await fails(rw, "no_such_tool")).code).toBe("not_found");
    });
  });

  describe("M10 auth and transport rules", () => {
    const expectChallenge = async (res: Response, code: string) => {
      expect(res.status).toBe(401);
      const header = res.headers.get("www-authenticate") ?? "";
      expect(header).toBe('Bearer realm="overmark"');
      expect(header).not.toContain("resource_metadata");
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe(code);
    };

    it("no credentials, cookie, session bearer, guest and widget tokens get 401", async () => {
      await expectChallenge(await post({}), "unauthenticated");
      await expectChallenge(await post({ cookie: w.users.owner.cookie }), "unauthenticated");
      await expectChallenge(
        await post({ authorization: `Bearer ${w.users.owner.bearer}` }),
        "unauthenticated",
      );
      await expectChallenge(
        await post({ authorization: `Bearer ${w.guests.p1.token}` }),
        "unauthenticated",
      );
      await expectChallenge(
        await post({ authorization: "Bearer omw_nonsense" }),
        "unauthenticated",
      );
      await expectChallenge(await post({ authorization: "Bearer omk_garbage" }), "invalid_api_key");
      // A cookie never upgrades a request that also carries a key.
      const both = await post({
        authorization: `Bearer ${w.keys.ro}`,
        cookie: w.users.owner.cookie,
      });
      expect(both.status).toBe(200);
    });

    it("x-api-key works too", async () => {
      expect((await post({ "x-api-key": w.keys.ro })).status).toBe(200);
    });

    it("a deleted key fails on the next call", async () => {
      const deps = { db: w.t.db, auth: w.t.auth, plans: createPlans(w.t.config) };
      const made = await apiKeys.create(deps, userCaller(w.users.owner.userId), w.O1, {
        name: "short-lived",
      });
      const c = await connect(made.key);
      await ok(c, "list_projects");
      await apiKeys.remove(w.t.db, userCaller(w.users.owner.userId), w.O1, made.apiKey.id);
      await expect(c.callTool({ name: "list_projects", arguments: {} })).rejects.toThrow();
      await expectChallenge(await post({ authorization: `Bearer ${made.key}` }), "invalid_api_key");
    });

    it("an expired key gets 401 invalid_api_key (review N6)", async () => {
      const deps = { db: w.t.db, auth: w.t.auth, plans: createPlans(w.t.config) };
      const made = await apiKeys.create(deps, userCaller(w.users.owner.userId), w.O1, {
        name: "expiring",
        expiresInDays: 1,
      });
      expect((await post({ authorization: `Bearer ${made.key}` })).status).toBe(200);
      await w.t.db
        .update(schema.apikey)
        .set({ expiresAt: new Date(Date.now() - 1000) })
        .where(eq(schema.apikey.id, made.apiKey.id));
      await expectChallenge(await post({ authorization: `Bearer ${made.key}` }), "invalid_api_key");
    });

    it("foreign Origin → 403; our own origin is fine", async () => {
      const res = await post({ authorization: `Bearer ${w.keys.rw}`, origin: "https://evil.test" });
      expect(res.status).toBe(403);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe("csrf");
      expect(
        (await post({ authorization: `Bearer ${w.keys.rw}`, origin: TEST_ORIGIN })).status,
      ).toBe(200);
    });

    it("GET and DELETE → 405 with Allow: POST", async () => {
      for (const method of ["GET", "DELETE"]) {
        const res = await w.t.request("/mcp", {
          method,
          headers: { authorization: `Bearer ${w.keys.rw}` },
        });
        expect(res.status).toBe(405);
        expect(res.headers.get("allow")).toBe("POST");
        expect(((await res.json()) as { error: { code: string } }).error.code).toBe(
          "method_not_allowed",
        );
      }
    });

    it("a body over 64 kB → 413; broken JSON → -32700; wrong type → 415", async () => {
      const big = await post({ authorization: `Bearer ${w.keys.rw}` }, `"${"a".repeat(70_000)}"`);
      expect(big.status).toBe(413);
      const broken = await post({ authorization: `Bearer ${w.keys.rw}` }, "{nope");
      expect(broken.status).toBe(400);
      expect(((await broken.json()) as { error: { code: number } }).error.code).toBe(-32700);
      const text = await w.t.request("/mcp", {
        method: "POST",
        headers: { authorization: `Bearer ${w.keys.rw}`, "content-type": "text/plain" },
        body: "{}",
      });
      expect(text.status).toBe(415);
    });

    it("a JSON-RPC batch → 400 -32600 before the key is looked at; nothing runs", async () => {
      const before = await w.t.db.select().from(schema.commentReply);
      const reply = (i: number) => ({
        jsonrpc: "2.0",
        id: i,
        method: "tools/call",
        params: { name: "reply_to_comment", arguments: { commentId: s.rep, body: `batch ${i}` } },
      });
      for (const headers of [{ authorization: `Bearer ${w.keys.rw}` }, {}] as Record<
        string,
        string
      >[]) {
        const res = await post(headers, [reply(1), reply(2), reply(3)]);
        expect(res.status).toBe(400);
        expect(((await res.json()) as { error: { code: number } }).error.code).toBe(-32600);
      }
      const single = await post({ authorization: `Bearer ${w.keys.rw}` }, [initialize()]);
      expect(single.status).toBe(400);
      expect(await w.t.db.select().from(schema.commentReply)).toHaveLength(before.length);
    });

    it("the key's own rate limit → 429 with Retry-After", async () => {
      const deps = { db: w.t.db, auth: w.t.auth, plans: createPlans(w.t.config) };
      const made = await apiKeys.create(deps, userCaller(w.users.owner.userId), w.O1, {
        name: "busy",
      });
      await w.t.db
        .update(schema.apikey)
        .set({ requestCount: 600, lastRequest: sql`now()` as unknown as Date })
        .where(eq(schema.apikey.id, made.apiKey.id));
      const res = await post({ authorization: `Bearer ${made.key}` });
      expect(res.status).toBe(429);
      expect(Number(res.headers.get("retry-after"))).toBeGreaterThan(0);
    });

    it("31 bad keys from one address → 429", async () => {
      const t2 = w.t.rebuild({
        rateLimits: { ...TEST_RATE_LIMITS, mcpUnauthIp: { max: 30, windowMs: 60_000 } },
      });
      const statuses: number[] = [];
      for (let i = 0; i < 31; i++) {
        const res = await t2.request("/mcp", {
          method: "POST",
          headers: { "content-type": "application/json", authorization: "Bearer omk_wrong" },
          body: JSON.stringify(initialize()),
        });
        statuses.push(res.status);
        if (i === 30) expect(Number(res.headers.get("retry-after"))).toBeGreaterThan(0);
      }
      expect(statuses.slice(0, 30).every((s) => s === 401)).toBe(true);
      expect(statuses[30]).toBe(429);
    });
  });

  describe("M11 logs", () => {
    it("one line per tool call; never the key, a body or a result", async () => {
      const marker = "Unique reply body 7f3a";
      logs.length = 0;
      await ok(rw, "reply_to_comment", { commentId: s.mod, body: marker });
      const lines = logs.filter((l) => l.component === "mcp");
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatchObject({
        tool: "reply_to_comment",
        keyId: w.keyIds.rw,
        outcome: "ok",
        ms: expect.any(Number),
      });
      const all = JSON.stringify(logs);
      expect(all).not.toContain(marker);
      expect(all).not.toContain(w.keys.rw);
    });
  });

  describe("M12 REST ?since=", () => {
    it("filters the REST list the same way, and refuses a bad instant", async () => {
      const list = async (q: string) =>
        (
          (await (await w.call(w.keys.rw, "GET", `/projects/${w.P1}/comments?${q}`)).json()) as {
            items: { id: string; lastActivityAt: string }[];
          }
        ).items;
      const all = await list("status=open,in_progress,resolved");
      const newest = all.reduce((a, b) => (a.lastActivityAt > b.lastActivityAt ? a : b));
      expect(
        await list(
          `status=open,in_progress,resolved&since=${encodeURIComponent(newest.lastActivityAt)}`,
        ),
      ).toEqual([]);
      const mcp = await ok<{ items: { id: string }[] }>(rw, "list_comments", {
        projectId: w.P1,
        status: "all",
        since: "2000-01-01T00:00:00Z",
      });
      const rest = await list("since=2000-01-01T00:00:00Z&limit=20");
      expect(mcp.items.map((i) => i.id)).toEqual(rest.map((i) => i.id));
      const bad = await w.call(w.keys.rw, "GET", `/projects/${w.P1}/comments?since=yesterday`);
      expect(bad.status).toBe(400);
    });
  });
});

async function one<T>(rows: Promise<T[]>): Promise<T> {
  const [row] = await rows;
  if (row === undefined) throw new Error("expected a row");
  return row;
}

function initialize() {
  return {
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: "2025-11-25",
      capabilities: {},
      clientInfo: { name: "raw", version: "1" },
    },
  };
}
