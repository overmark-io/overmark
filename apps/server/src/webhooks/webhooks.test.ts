import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { Writable } from "node:stream";
import { schema } from "@overmark/db";
import type { WebhookDelivery, WebhookEndpoint } from "@overmark/shared/types";
import { and, eq, sql } from "drizzle-orm";
import { pino } from "pino";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../app";
import { TEST_ORIGIN } from "../test/harness";
import { COMMENT_DOMAINS, createWorld, postComment, seedComments, type World } from "../test/world";
import { databaseReachable } from "../test-db";
import type { EventPayload } from "./payload";
import { encryptSecret } from "./secrets";
import type { ResolvedAddress, Resolver } from "./ssrf";
import { verifyWebhook } from "./verify-example";
import { createWebhookWorker, type WebhookWorker } from "./worker";

// Webhooks over the Postgres harness (MCP and webhooks design §6.2, W1–W14). Receivers are real
// HTTP servers on 127.0.0.1; `WEBHOOK_ALLOWED_HOSTS=127.0.0.1/32` lets the worker reach them, and
// `NODE_ENV=test` allows http. Public host names resolve through a stub resolver.

const reachable = await databaseReachable();

interface Received {
  path: string;
  headers: IncomingMessage["headers"];
  body: string;
}

interface Receiver {
  url: string;
  port: number;
  received: Received[];
  /** Answer for the next requests: status, headers, body, delay. */
  reply: (req: Received) => {
    status: number;
    headers?: Record<string, string>;
    body?: string | Buffer;
    delayMs?: number;
  };
  inFlight: number;
  maxInFlight: number;
  /** Bumped by `reset()`, so a late reply from an earlier test can't change this test's counts. */
  epoch: number;
  reset(): void;
  close(): Promise<void>;
}

async function startReceiver(): Promise<Receiver> {
  const r: Receiver = {
    url: "",
    port: 0,
    received: [],
    reply: () => ({ status: 200, body: "ok" }),
    inFlight: 0,
    maxInFlight: 0,
    epoch: 0,
    reset: () => {
      r.epoch++;
      r.inFlight = 0;
      r.maxInFlight = 0;
    },
    close: async () => {},
  };
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const epoch = r.epoch;
      r.inFlight++;
      r.maxInFlight = Math.max(r.maxInFlight, r.inFlight);
      const got = {
        path: req.url ?? "",
        headers: req.headers,
        body: Buffer.concat(chunks).toString("utf8"),
      };
      r.received.push(got);
      const answer = r.reply(got);
      const done = () => {
        if (epoch === r.epoch) r.inFlight--;
        if (res.destroyed) return;
        res.writeHead(answer.status, answer.headers ?? {});
        res.end(answer.body ?? "");
      };
      if (answer.delayMs) setTimeout(done, answer.delayMs);
      else done();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  r.port = (server.address() as AddressInfo).port;
  r.url = `http://127.0.0.1:${r.port}`;
  r.close = () =>
    new Promise((resolve) => {
      server.closeAllConnections();
      server.close(() => resolve());
    });
  return r;
}

/** DNS stub: `name → addresses`; anything else does not resolve. */
function stubResolver(
  table: Record<string, string[]>,
): Resolver & { table: Record<string, string[]> } {
  const fn = (async (hostname: string): Promise<ResolvedAddress[]> => {
    const list = fn.table[hostname.toLowerCase()];
    if (!list) throw Object.assign(new Error("not found"), { code: "ENOTFOUND" });
    return list.map((address) => ({ address, family: address.includes(":") ? 6 : 4 }));
  }) as Resolver & { table: Record<string, string[]> };
  fn.table = table;
  return fn;
}

const ENV = { WEBHOOK_ALLOWED_HOSTS: "127.0.0.1/32", NODE_ENV: "test" };

describe.skipIf(!reachable)("webhooks", () => {
  let w: World;
  let rx: Receiver;
  let rx2: Receiver;
  let worker: WebhookWorker;
  const resolve = stubResolver({
    "hooks.example.com": ["93.184.216.34"],
    "rebind.example.com": ["93.184.216.34"],
  });
  const logLines: string[] = [];
  const logger = pino(
    { level: "info" },
    new Writable({
      write(chunk, _enc, cb) {
        logLines.push(String(chunk));
        cb();
      },
    }),
  );

  const swapWorker = (options: Partial<Parameters<typeof createWebhookWorker>[0]> = {}) => {
    worker = createWebhookWorker({ db: w.t.db, logger, config: w.t.config, resolve, ...options });
    w.t = w.t.rebuild({ webhooks: { worker, resolve } });
    return worker;
  };

  beforeAll(async () => {
    rx = await startReceiver();
    rx2 = await startReceiver();
    w = await createWorld({ env: ENV, logger, webhooks: { resolve } });
    await seedComments(w);
    swapWorker();
  });
  afterAll(async () => {
    await worker?.stop();
    await rx?.close();
    await rx2?.close();
    await w?.t.close();
  });
  beforeEach(() => {
    rx.received.length = 0;
    rx2.received.length = 0;
    rx.reply = () => ({ status: 200, body: "ok" });
    rx.reset();
  });
  afterEach(async () => {
    await w.t.db.execute(sql`delete from webhook_endpoint`);
  });

  const base = (projectId = w.P1) => `/projects/${projectId}/webhooks`;

  async function createHook(
    body: { url?: string; events?: string[]; description?: string } = {},
    projectId = w.P1,
  ): Promise<{ webhook: WebhookEndpoint; secret: string }> {
    const res = await w.call(w.users.owner, "POST", base(projectId), {
      url: body.url ?? `${rx.url}/hook`,
      events: body.events ?? [
        "comment.created",
        "comment.updated",
        "comment.deleted",
        "reply.created",
        "reply.updated",
        "reply.deleted",
      ],
      ...(body.description ? { description: body.description } : {}),
    });
    expect(res.status, await res.clone().text()).toBe(201);
    return (await res.json()) as { webhook: WebhookEndpoint; secret: string };
  }

  const deliveries = (endpointId: string) =>
    w.t.db
      .select()
      .from(schema.webhookDelivery)
      .where(eq(schema.webhookDelivery.endpointId, endpointId))
      .orderBy(schema.webhookDelivery.createdAt, schema.webhookDelivery.id);

  const newComment = (body = "Button overlaps", extra: Record<string, unknown> = {}) =>
    postComment(w, w.users.rep, w.P1, {
      body,
      url: `https://${COMMENT_DOMAINS.P1}/cart?x=1`,
      ...extra,
    });

  /** Makes every pending delivery of the endpoint due now, and ends its pause (time passed). */
  const dueNow = async (endpointId: string) => {
    await w.t.db.execute(
      sql`update webhook_delivery set next_attempt_at = now() where endpoint_id = ${endpointId} and status = 'pending'`,
    );
    await w.t.db.execute(
      sql`update webhook_endpoint set paused_until = null where id = ${endpointId}`,
    );
  };

  describe("W1: who may manage webhooks", () => {
    it("org owner, org admin, project admin and the instance admin (noted) are allowed", async () => {
      for (const u of [w.users.owner, w.users.orgAdmin, w.users.padmin]) {
        const res = await w.call(u, "GET", base());
        expect(res.status).toBe(200);
      }
      const before = new Date();
      const res = await w.call(w.users.root, "GET", base());
      expect(res.status).toBe(200);
      const noted = await w.t.db
        .select()
        .from(schema.auditLog)
        .where(
          and(
            eq(schema.auditLog.actorId, w.users.root.userId),
            eq(schema.auditLog.action, "instance.access"),
          ),
        );
      expect(noted.some((r) => r.createdAt >= new Date(before.getTime() - 1000))).toBe(true);
      const created = await w.call(w.users.root, "POST", base(), {
        url: `${rx.url}/hook`,
        events: ["comment.created"],
      });
      expect(created.status).toBe(201);
    });

    it("moderator, reporter, guest and API keys get 403; another organization gets 404", async () => {
      const { webhook } = await createHook();
      const paths: [string, string, unknown?][] = [
        ["GET", base()],
        ["POST", base(), { url: `${rx.url}/hook`, events: ["comment.created"] }],
        ["PATCH", `${base()}/${webhook.id}`, { description: "x" }],
        ["DELETE", `${base()}/${webhook.id}`],
        ["POST", `${base()}/${webhook.id}/secret`],
        ["POST", `${base()}/${webhook.id}/rotate-secret`, {}],
        ["POST", `${base()}/${webhook.id}/test`],
        ["GET", `${base()}/${webhook.id}/deliveries`],
      ];
      for (const cred of [w.users.mod, w.users.rep, w.guests.p1.token, w.keys.rw, w.keys.ro]) {
        for (const [method, path, body] of paths) {
          const res = await w.call(cred, method, path, body);
          expect(res.status, `${method} ${path}`).toBe(403);
        }
      }
      for (const cred of [w.users.xowner, w.users.stranger, w.keys.x]) {
        for (const [method, path, body] of paths) {
          const res = await w.call(cred, method, path, body);
          expect(res.status, `${method} ${path}`).toBe(404);
        }
      }
      // Another project's webhook through this project's path: 404.
      const other = await createHook({}, w.P2);
      expect((await w.call(w.users.owner, "GET", `${base()}/${other.webhook.id}`)).status).toBe(
        404,
      );
      expect((await w.call(w.users.padmin, "DELETE", `${base()}/${other.webhook.id}`)).status).toBe(
        404,
      );
    });

    it("projects show `can.webhooks` the same way", async () => {
      const can = async (u: Parameters<World["call"]>[0]) =>
        (
          (await (await w.call(u, "GET", `/projects/${w.P1}`)).json()) as {
            can: { webhooks: boolean };
          }
        ).can.webhooks;
      expect(await can(w.users.owner)).toBe(true);
      expect(await can(w.users.padmin)).toBe(true);
      expect(await can(w.users.mod)).toBe(false);
      expect(await can(w.keys.rw)).toBe(false);
    });
  });

  describe("W2: creating", () => {
    it("checks the URL: private address, unresolvable, userinfo, fragment, http in production", async () => {
      const post = (url: string) =>
        w.call(w.users.owner, "POST", base(), { url, events: ["comment.created"] });
      resolve.table["internal.example.com"] = ["10.0.0.5"];
      resolve.table["mixed.example.com"] = ["93.184.216.34", "192.168.1.1"];
      for (const url of [
        "https://internal.example.com/hook",
        "https://mixed.example.com/hook",
        "https://169.254.169.254/latest",
        "http://169.254.169.254/",
        "https://[::ffff:10.0.0.1]/",
        "https://localhost/hook",
      ]) {
        const res = await post(url);
        expect(res.status, url).toBe(400);
        const body = (await res.json()) as {
          error: { message: string; details: { field: string } };
        };
        expect(body.error.message).toMatch(/private network/);
        expect(body.error.message).not.toMatch(/WEBHOOK_ALLOWED_HOSTS/);
        expect(body.error.details.field).toBe("url");
      }
      const root = await w.call(w.users.root, "POST", base(), {
        url: "https://internal.example.com/hook",
        events: ["comment.created"],
      });
      expect(((await root.json()) as { error: { message: string } }).error.message).toMatch(
        /WEBHOOK_ALLOWED_HOSTS/,
      );
      const nx = await post("https://nowhere.example.com/hook");
      expect(nx.status).toBe(400);
      expect(((await nx.json()) as { error: { message: string } }).error.message).toBe(
        "We couldn't find that host.",
      );
      expect((await post("https://u:p@hooks.example.com/")).status).toBe(400);
      expect((await post("https://hooks.example.com/#x")).status).toBe(400);
      expect((await post("ftp://hooks.example.com/")).status).toBe(400);
      expect(
        (
          await w.call(w.users.owner, "POST", base(), {
            url: "https://hooks.example.com/",
            events: [],
          })
        ).status,
      ).toBe(400);
      expect(
        (
          await w.call(w.users.owner, "POST", base(), {
            url: "https://hooks.example.com/",
            events: ["comment.created", "comment.created"],
          })
        ).status,
      ).toBe(400);
      expect(
        (
          await w.call(w.users.owner, "POST", base(), {
            url: "https://hooks.example.com/",
            events: ["comment.mentioned"],
          })
        ).status,
      ).toBe(400);
      expect((await post("https://hooks.example.com/hook")).status).toBe(201);

      // Production: http refused, https fine.
      const prod = w.t.rebuild({
        env: { ...ENV, NODE_ENV: "production", WEBHOOK_ALLOWED_HOSTS: "" },
        webhooks: { worker, resolve },
      });
      const req = (url: string) =>
        prod.request(`/api/v1${base()}`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: TEST_ORIGIN,
            cookie: w.users.owner.cookie,
          },
          body: JSON.stringify({ url, events: ["comment.created"] }),
        });
      expect((await req("http://hooks.example.com/hook")).status).toBe(400);
      expect((await req("https://hooks.example.com/prod")).status).toBe(201);
    });

    it("at most 10 per project (409 limit_reached)", async () => {
      for (let i = 0; i < 10; i++) await createHook({ url: `https://hooks.example.com/${i}` });
      const res = await w.call(w.users.owner, "POST", base(), {
        url: "https://hooks.example.com/11",
        events: ["comment.created"],
      });
      expect(res.status).toBe(409);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe("limit_reached");
    });

    it("returns the secret once; list, detail and logs never carry it; audit has the host only", async () => {
      logLines.length = 0;
      const { webhook, secret } = await createHook({
        url: `${rx.url}/hook/tok_secretpath`,
        description: "CI",
      });
      expect(secret).toMatch(/^whsec_/);
      expect(webhook.secretStart).toBe(secret.slice(0, 12));
      const list = await (await w.call(w.users.owner, "GET", base())).text();
      const detail = await (await w.call(w.users.owner, "GET", `${base()}/${webhook.id}`)).text();
      for (const text of [list, detail, logLines.join("\n")]) {
        expect(text).not.toContain(secret.slice(6));
      }
      const [row] = await w.t.db
        .select()
        .from(schema.webhookEndpoint)
        .where(eq(schema.webhookEndpoint.id, webhook.id));
      expect(row?.secretEnc).not.toContain(secret.slice(6, 20));
      const [audit] = await w.t.db
        .select()
        .from(schema.auditLog)
        .where(
          and(
            eq(schema.auditLog.action, "webhook.create"),
            eq(schema.auditLog.targetId, webhook.id),
          ),
        );
      expect(audit?.meta).toEqual({
        webhookId: webhook.id,
        host: `127.0.0.1:${rx.port}`,
        events: webhook.events,
      });
      expect(JSON.stringify(audit?.meta)).not.toContain("tok_secretpath");
    });

    it("PATCH changes fields, disables by hand (pending rows fail) and re-enables with reset counters", async () => {
      const { webhook } = await createHook();
      await newComment("queued before the switch");
      const off = await w.call(w.users.padmin, "PATCH", `${base()}/${webhook.id}`, {
        enabled: false,
        description: "Paused",
      });
      expect(off.status).toBe(200);
      const offBody = (await off.json()) as { webhook: WebhookEndpoint };
      expect(offBody.webhook).toMatchObject({
        enabled: false,
        disabledReason: "manual",
        description: "Paused",
      });
      expect((await deliveries(webhook.id)).map((d) => d.status)).toEqual(["failed"]);
      await w.t.db
        .update(schema.webhookEndpoint)
        .set({ consecutiveFailures: 4, failingSince: new Date() })
        .where(eq(schema.webhookEndpoint.id, webhook.id));
      const on = (await (
        await w.call(w.users.padmin, "PATCH", `${base()}/${webhook.id}`, { enabled: true })
      ).json()) as {
        webhook: WebhookEndpoint;
      };
      expect(on.webhook).toMatchObject({
        enabled: true,
        disabledReason: null,
        disabledAt: null,
        consecutiveFailures: 0,
        failingSince: null,
      });
      expect((await w.call(w.users.padmin, "PATCH", `${base()}/${webhook.id}`, {})).status).toBe(
        400,
      );
      expect((await w.call(w.users.padmin, "DELETE", `${base()}/${webhook.id}`)).status).toBe(204);
      expect((await w.call(w.users.padmin, "GET", `${base()}/${webhook.id}`)).status).toBe(404);
    });
  });

  describe("W3: the listener", () => {
    it("a removed screenshot is comment.updated with changes [screenshot]", async () => {
      const { uploadImage } = await import("../test/world");
      const { makePng } = await import("../test/images");
      const { webhook } = await createHook();
      const uploadId = await uploadImage(w, w.users.rep, w.P1, makePng(64, 40));
      const id = await newComment("with a shot", { screenshot: { uploadId } });
      const created = JSON.parse(
        (await deliveries(webhook.id))[0]?.payload ?? "{}",
      ) as EventPayload;
      expect(created.data.comment.screenshot).toMatchObject({
        url: expect.stringMatching(new RegExp(`^${TEST_ORIGIN}/api/v1/attachments/`)),
      });
      expect((await w.call(w.users.rep, "DELETE", `/comments/${id}/screenshot`)).status).toBe(204);
      const rows = await deliveries(webhook.id);
      expect(rows.map((r) => r.eventType)).toEqual(["comment.created", "comment.updated"]);
      const updated = JSON.parse(rows[1]?.payload ?? "{}") as EventPayload;
      expect(updated.data.changes).toEqual([{ field: "screenshot" }]);
      expect(updated.data.comment.screenshot).toBeNull();
    });

    it("queues one row per subscribed enabled endpoint, none for others", async () => {
      const all = await createHook();
      const onlyReplies = await createHook({ events: ["reply.created"] });
      const disabled = await createHook();
      await w.call(w.users.owner, "PATCH", `${base()}/${disabled.webhook.id}`, { enabled: false });
      const p2 = await createHook({}, w.P2);
      const id = await newComment();
      const rows = await deliveries(all.webhook.id);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        eventType: "comment.created",
        status: "pending",
        commentId: id,
        projectId: w.P1,
      });
      expect(rows[0]?.messageId).toMatch(/^msg_/);
      expect(await deliveries(onlyReplies.webhook.id)).toHaveLength(0);
      expect(await deliveries(disabled.webhook.id)).toHaveLength(0);
      expect(await deliveries(p2.webhook.id)).toHaveLength(0);
      // Mentions produce no webhook event.
      const types = (await deliveries(all.webhook.id)).map((d) => d.eventType);
      expect(types).not.toContain("comment.mentioned");
    });

    it("a rolled-back change leaves no row", async () => {
      const { webhook } = await createHook();
      // The listener has written its row inside the change's transaction; the change then fails.
      const { recordChange } = await import("../services/comments/changes");
      const [c] = await w.t.db
        .select()
        .from(schema.comment)
        .where(eq(schema.comment.projectId, w.P1))
        .limit(1);
      const [p] = await w.t.db.select().from(schema.project).where(eq(schema.project.id, w.P1));
      await expect(
        w.t.db.transaction(async (tx) => {
          if (!c || !p) throw new Error("seed missing");
          await recordChange(
            tx,
            { events: w.t.events },
            {
              billing: w.t.config.billing,
              type: "user",
              id: w.users.owner.userId,
              label: "o",
              via: "organization",
              ip: null,
            },
            p,
            {
              kind: "comment.status_changed",
              comment: c,
              from: "open",
              to: "in_progress",
            },
          );
          expect(
            (
              await tx
                .select()
                .from(schema.webhookDelivery)
                .where(eq(schema.webhookDelivery.endpointId, webhook.id))
            ).length,
          ).toBe(1);
          throw new Error("rollback");
        }),
      ).rejects.toThrow("rollback");
      expect(await deliveries(webhook.id)).toHaveLength(0);
    });

    it("one PATCH with body, status and assignee sends one comment.updated with three changes", async () => {
      const id = await newComment("before");
      const { webhook } = await createHook();
      const res = await w.call(w.users.mod, "PATCH", `/comments/${id}`, {
        body: "after",
        status: "resolved",
        assigneeId: w.users.padmin.userId,
      });
      expect(res.status).toBe(200);
      const rows = await deliveries(webhook.id);
      expect(rows).toHaveLength(1);
      const payload = JSON.parse(rows[0]?.payload ?? "{}") as EventPayload;
      expect(payload.type).toBe("comment.updated");
      expect(payload.data.changes).toEqual([
        { field: "body" },
        { field: "status", from: "open", to: "resolved" },
        {
          field: "assignee",
          from: null,
          to: { id: w.users.padmin.userId, name: "Project Admin" },
          cause: "assign",
        },
      ]);
      expect(payload.data.comment).toMatchObject({
        body: "after",
        status: "resolved",
        assignee: { id: w.users.padmin.userId },
      });
      // Two separate PATCHes: two deliveries.
      await w.call(w.users.mod, "PATCH", `/comments/${id}`, { status: "open" });
      expect(await deliveries(webhook.id)).toHaveLength(2);
    });

    it("screenshot removal, replies and deletion map to their events", async () => {
      const { webhook } = await createHook();
      const id = await newComment();
      const reply = (await (
        await w.call(w.users.mod, "POST", `/comments/${id}/replies`, { body: "on it" })
      ).json()) as {
        reply: { id: string };
      };
      const r = `/comments/${id}/replies/${reply.reply.id}`;
      expect((await w.call(w.users.mod, "PATCH", r, { body: "on it, edited" })).status).toBe(200);
      expect((await w.call(w.users.mod, "DELETE", r)).status).toBe(204);
      expect((await w.call(w.users.mod, "DELETE", `/comments/${id}`)).status).toBe(204);
      const rows = await deliveries(webhook.id);
      expect(rows.map((r) => r.eventType)).toEqual([
        "comment.created",
        "reply.created",
        "reply.updated",
        "reply.deleted",
        "comment.deleted",
      ]);
      const payloads = rows.map((r) => JSON.parse(r.payload) as EventPayload);
      expect(payloads[1]?.data.reply).toMatchObject({
        id: reply.reply.id,
        body: "on it",
        author: { type: "user", name: "Moderator" },
      });
      expect(payloads[3]?.data.reply).toEqual({ id: reply.reply.id });
      expect(payloads[4]?.data.comment.id).toBe(id);
    });
  });

  describe("W4: delivery end to end", () => {
    it("the receiver gets the headers, the signature verifies, the payload has the design's shape", async () => {
      const { webhook, secret } = await createHook();
      const id = await newComment(`Button overlaps @[user:${w.users.mod.userId}]`, {
        pageTitle: "Cart",
        anchor: {
          selector: "#buy",
          xpath: "/html/body/button",
          textSnippet: "Buy",
          offsetX: 0.4,
          offsetY: 0.6,
        },
        viewport: { w: 1280, h: 800, dpr: 2, scrollX: 0, scrollY: 300 },
        userAgent: "UA/1",
        metadata: { mode: "bug" },
        consoleLogs: [
          { level: "error", message: "boom" },
          { level: "warn", message: "careful" },
        ],
      });
      expect(await worker.tick()).toBe(1);
      expect(rx.received).toHaveLength(1);
      const got = rx.received[0] as Received;
      expect(got.path).toBe("/hook");
      expect(got.headers["content-type"]).toBe("application/json");
      expect(got.headers["user-agent"]).toMatch(
        /^Overmark-Webhooks\/.+ \(\+https:\/\/overmark\.io\)$/,
      );
      expect(got.headers["overmark-event"]).toBe("comment.created");
      const [row] = await deliveries(webhook.id);
      expect(got.headers["webhook-id"]).toBe(row?.messageId);
      expect(Math.abs(Number(got.headers["webhook-timestamp"]) - Date.now() / 1000)).toBeLessThan(
        10,
      );
      expect(got.headers["webhook-signature"]).toMatch(/^v1,[A-Za-z0-9+/]+=*$/);
      expect(verifyWebhook(secret, got.headers as Record<string, string>, got.body)).toBe(true);
      expect(got.body).toBe(row?.payload);
      const payload = JSON.parse(got.body) as EventPayload;
      expect(payload).toMatchObject({
        type: "comment.created",
        data: {
          organization: { id: w.O1, name: "Org One" },
          project: { id: w.P1, name: "Shop" },
          actor: { type: "user", id: w.users.rep.userId, name: "Reporter" },
          comment: {
            id,
            status: "open",
            text: "Button overlaps @Moderator",
            body: `Button overlaps @[user:${w.users.mod.userId}]`,
            mentions: [{ type: "user", id: w.users.mod.userId, name: "Moderator" }],
            author: { type: "user", id: w.users.rep.userId, name: "Reporter" },
            assignee: null,
            url: `https://${COMMENT_DOMAINS.P1}/cart?x=1`,
            pageTitle: "Cart",
            element: {
              selector: "#buy",
              xpath: "/html/body/button",
              textSnippet: "Buy",
              offsetX: 0.4,
              offsetY: 0.6,
            },
            viewport: { w: 1280, h: 800, dpr: 2, scrollX: 0, scrollY: 300 },
            userAgent: "UA/1",
            metadata: { mode: "bug" },
            consoleLogCount: 2,
            screenshot: null,
            replyCount: 0,
            resolvedAt: null,
            links: {
              dashboard: `${TEST_ORIGIN}/c/${id}`,
              site: `https://${COMMENT_DOMAINS.P1}/cart?x=1#overmark-thread=${id}`,
            },
          },
          reply: null,
          changes: [],
        },
      });
      expect(payload.data.eventId).toBeTruthy();
      expect(payload.timestamp).toBe(payload.data.comment.lastActivityAt);
      expect(got.body).not.toContain("boom");
      const [after] = await deliveries(webhook.id);
      expect(after).toMatchObject({
        status: "delivered",
        attempts: 1,
        responseStatus: 200,
        responseExcerpt: "ok",
        lastError: null,
      });
      expect(after?.responseMs).toBeGreaterThanOrEqual(0);
      expect(after?.deliveredAt).not.toBeNull();
      const [ep] = await w.t.db
        .select()
        .from(schema.webhookEndpoint)
        .where(eq(schema.webhookEndpoint.id, webhook.id));
      expect(ep).toMatchObject({ consecutiveFailures: 0, failingSince: null, leaseUntil: null });
      expect(ep?.lastSuccessAt).not.toBeNull();
      // The delivery list and detail.
      const page = (await (
        await w.call(w.users.owner, "GET", `${base()}/${webhook.id}/deliveries`)
      ).json()) as {
        items: WebhookDelivery[];
      };
      expect(page.items[0]).toMatchObject({
        status: "delivered",
        responseStatus: 200,
        eventType: "comment.created",
        nextAttemptAt: null,
      });
      const detail = (await (
        await w.call(w.users.owner, "GET", `${base()}/${webhook.id}/deliveries/${after?.id}`)
      ).json()) as {
        delivery: { payload: string; responseExcerpt: string };
      };
      expect(JSON.parse(detail.delivery.payload)).toEqual(payload);
      expect(detail.delivery.payload).toContain("\n  ");
      expect(detail.delivery.responseExcerpt).toBe("ok");
    });
  });

  describe("W5: retries", () => {
    it("500 → pending with the backoff; after attempt 8 → failed", async () => {
      const { webhook } = await createHook();
      rx.reply = () => ({ status: 500, body: "nope" });
      await newComment();
      await worker.tick();
      let [row] = await deliveries(webhook.id);
      expect(row).toMatchObject({
        status: "pending",
        attempts: 1,
        responseStatus: 500,
        lastError: "HTTP 500",
      });
      const wait = ((row?.nextAttemptAt.getTime() ?? 0) - Date.now()) / 1000;
      expect(wait).toBeGreaterThan(2);
      expect(wait).toBeLessThan(6);
      for (let i = 2; i <= 8; i++) {
        await dueNow(webhook.id);
        await worker.tick();
      }
      [row] = await deliveries(webhook.id);
      expect(row).toMatchObject({ status: "failed", attempts: 8 });
      expect(rx.received).toHaveLength(8);
      const [ep] = await w.t.db
        .select()
        .from(schema.webhookEndpoint)
        .where(eq(schema.webhookEndpoint.id, webhook.id));
      expect(ep?.consecutiveFailures).toBe(8);
      expect(ep?.failingSince).not.toBeNull();
      expect(ep?.enabled).toBe(true);
    });

    it("Retry-After: 120 on a 429 is honoured", async () => {
      const { webhook } = await createHook();
      rx.reply = () => ({ status: 429, headers: { "retry-after": "120" } });
      await newComment();
      await worker.tick();
      const [row] = await deliveries(webhook.id);
      const wait = ((row?.nextAttemptAt.getTime() ?? 0) - Date.now()) / 1000;
      expect(wait).toBeGreaterThan(115);
      expect(wait).toBeLessThan(125);
    });

    it("a success after failures resets the endpoint's counters", async () => {
      const { webhook } = await createHook();
      rx.reply = () => ({ status: 502 });
      await newComment();
      await worker.tick();
      rx.reply = () => ({ status: 204 });
      await dueNow(webhook.id);
      await worker.tick();
      const [ep] = await w.t.db
        .select()
        .from(schema.webhookEndpoint)
        .where(eq(schema.webhookEndpoint.id, webhook.id));
      expect(ep).toMatchObject({ consecutiveFailures: 0, failingSince: null });
    });
  });

  describe("W6: disabling", () => {
    it("410 disables the endpoint at once (gone), its other pending rows fail", async () => {
      const { webhook } = await createHook();
      rx.reply = () => ({ status: 410 });
      await newComment("one");
      await newComment("two");
      await worker.tick();
      const [ep] = await w.t.db
        .select()
        .from(schema.webhookEndpoint)
        .where(eq(schema.webhookEndpoint.id, webhook.id));
      expect(ep).toMatchObject({ enabled: false, disabledReason: "gone" });
      expect((await deliveries(webhook.id)).map((d) => [d.status, d.lastError])).toEqual([
        ["failed", "HTTP 410"],
        ["failed", "endpoint disabled"],
      ]);
      expect(rx.received).toHaveLength(1);
      // New events are not queued for it.
      await newComment("three");
      expect(await deliveries(webhook.id)).toHaveLength(2);
    });

    it("auto-disables after 72 h without success and ≥ 10 failures, with an audit row by the system", async () => {
      const { webhook } = await createHook();
      rx.reply = () => ({ status: 500 });
      await newComment("a");
      await newComment("b");
      await w.t.db.execute(sql`
        update webhook_endpoint set consecutive_failures = 9, failing_since = now() - interval '71 hours 59 minutes'
        where id = ${webhook.id}`);
      await worker.tick();
      let [ep] = await w.t.db
        .select()
        .from(schema.webhookEndpoint)
        .where(eq(schema.webhookEndpoint.id, webhook.id));
      expect(ep).toMatchObject({ enabled: true, consecutiveFailures: 10 });
      await w.t.db.execute(
        sql`update webhook_endpoint set failing_since = now() - interval '72 hours' where id = ${webhook.id}`,
      );
      await dueNow(webhook.id);
      await worker.tick();
      [ep] = await w.t.db
        .select()
        .from(schema.webhookEndpoint)
        .where(eq(schema.webhookEndpoint.id, webhook.id));
      expect(ep).toMatchObject({ enabled: false, disabledReason: "failing" });
      const rows = await deliveries(webhook.id);
      expect(rows.every((r) => r.status === "failed")).toBe(true);
      expect(rows.some((r) => r.lastError === "endpoint disabled")).toBe(true);
      const [audit] = await w.t.db
        .select()
        .from(schema.auditLog)
        .where(
          and(
            eq(schema.auditLog.action, "webhook.disable"),
            eq(schema.auditLog.targetId, webhook.id),
          ),
        );
      expect(audit).toMatchObject({
        actorType: "system",
        via: "system",
        organizationId: w.O1,
        projectId: w.P1,
      });
      expect(audit?.meta).toMatchObject({
        webhookId: webhook.id,
        reason: "failing",
        host: `127.0.0.1:${rx.port}`,
      });
    });
  });

  describe("W7: redirects", () => {
    it("a 302 is a failure and the target is never called", async () => {
      const { webhook } = await createHook();
      rx.reply = () => ({ status: 302, headers: { location: `${rx2.url}/stolen` } });
      await newComment();
      await worker.tick();
      expect(rx2.received).toHaveLength(0);
      const [row] = await deliveries(webhook.id);
      expect(row).toMatchObject({
        status: "pending",
        responseStatus: 302,
        lastError: "redirect 302 not followed",
      });
    });
  });

  describe("W8: timeouts and big responses", () => {
    it("a receiver slower than the total timeout fails with `timeout`", async () => {
      const slow = swapWorker({ timeouts: { totalMs: 300 } });
      try {
        const { webhook } = await createHook();
        rx.reply = () => ({ status: 200, delayMs: 1000 });
        await newComment();
        const start = Date.now();
        await slow.tick();
        expect(Date.now() - start).toBeLessThan(900);
        const [row] = await deliveries(webhook.id);
        expect(row).toMatchObject({
          status: "pending",
          lastError: "timeout",
          responseStatus: null,
        });
      } finally {
        await slow.stop();
        swapWorker();
      }
    });

    it("keeps at most 1 024 bytes of a 1 MB response, control characters removed", async () => {
      const { webhook } = await createHook();
      rx.reply = () => ({
        status: 200,
        body: Buffer.concat([Buffer.from("A\u0000B\u001b"), Buffer.alloc(1_000_000, "x")]),
      });
      await newComment();
      await worker.tick();
      const [row] = await deliveries(webhook.id);
      expect(row?.status).toBe("delivered");
      expect(row?.responseExcerpt?.startsWith("ABxx")).toBe(true);
      expect(Buffer.byteLength(row?.responseExcerpt ?? "")).toBeLessThanOrEqual(1024);
    });
  });

  describe("W9: SSRF at send time", () => {
    it("allowlist removed after saving → refused without a connection", async () => {
      const { webhook } = await createHook();
      await newComment();
      const strict = createWebhookWorker({
        db: w.t.db,
        logger,
        config: {
          ...w.t.config,
          webhooks: { production: false, allowedHosts: { names: [], cidrs: [] } },
        },
        resolve,
      });
      try {
        await strict.tick();
      } finally {
        await strict.stop();
      }
      expect(rx.received).toHaveLength(0);
      const [row] = await deliveries(webhook.id);
      expect(row).toMatchObject({
        status: "pending",
        lastError: "address refused (private network)",
        responseStatus: null,
      });
    });

    it("DNS rebinding: public at save, 10.0.0.1 at send → refused", async () => {
      resolve.table["rebind.example.com"] = ["93.184.216.34"];
      const { webhook } = await createHook({ url: "http://rebind.example.com:9/hook" });
      resolve.table["rebind.example.com"] = ["10.0.0.1"];
      await newComment();
      await worker.tick();
      const [row] = await deliveries(webhook.id);
      expect(row?.lastError).toBe("address refused (private network)");
    });

    it("a name resolving to the allowlisted receiver is still reached through the checked address", async () => {
      resolve.table["receiver.example.com"] = ["127.0.0.1"];
      const { webhook } = await createHook({ url: `http://receiver.example.com:${rx.port}/named` });
      await newComment();
      await worker.tick();
      expect(rx.received.map((r) => r.path)).toEqual(["/named"]);
      expect((await deliveries(webhook.id))[0]?.status).toBe("delivered");
    });

    it("an IP-literal metadata URL is refused at save and at send", async () => {
      const save = await w.call(w.users.owner, "POST", base(), {
        url: "http://169.254.169.254/latest",
        events: ["comment.created"],
      });
      expect(save.status).toBe(400);
      // Written past the route (as if saved before a rule change): still refused when sent.
      const { webhook } = await createHook();
      await w.t.db
        .update(schema.webhookEndpoint)
        .set({ url: "http://169.254.169.254/latest" })
        .where(eq(schema.webhookEndpoint.id, webhook.id));
      await newComment();
      await worker.tick();
      const [row] = await deliveries(webhook.id);
      expect(row?.lastError).toBe("address refused (private network)");
    });
  });

  describe("W10: ordering and leases", () => {
    it("three deliveries to one endpoint go out oldest first, never two at once", async () => {
      const { webhook } = await createHook();
      rx.reply = () => ({ status: 200, delayMs: 50 });
      const ids = [await newComment("1"), await newComment("2"), await newComment("3")];
      await worker.tick();
      expect(rx.maxInFlight).toBe(1);
      expect(rx.received.map((r) => (JSON.parse(r.body) as EventPayload).data.comment.id)).toEqual(
        ids,
      );
      expect((await deliveries(webhook.id)).every((d) => d.status === "delivered")).toBe(true);
    });

    it("two workers on one database never send the same delivery twice", async () => {
      const { webhook } = await createHook();
      const other = createWebhookWorker({ db: w.t.db, logger, config: w.t.config, resolve });
      try {
        rx.reply = () => ({ status: 200, delayMs: 20 });
        for (let i = 0; i < 6; i++) await newComment(`c${i}`);
        await Promise.all([worker.tick(), other.tick(), worker.tick(), other.tick()]);
        await Promise.all([worker.tick(), other.tick()]);
      } finally {
        await other.stop();
      }
      const ids = rx.received.map((r) => r.headers["webhook-id"]);
      expect(ids).toHaveLength(6);
      expect(new Set(ids).size).toBe(6);
      expect(rx.maxInFlight).toBe(1);
      expect(
        (await deliveries(webhook.id)).every((d) => d.status === "delivered" && d.attempts === 1),
      ).toBe(true);
    });

    it("a stale `sending` row is retried after its lease, and the old attempt cannot finish it", async () => {
      const { webhook } = await createHook();
      await newComment();
      await w.t.db.execute(sql`
        update webhook_delivery set status = 'sending', attempts = 1, locked_until = now() - interval '1 second'
        where endpoint_id = ${webhook.id}`);
      await w.t.db.execute(
        sql`update webhook_endpoint set lease_until = now() - interval '1 second' where id = ${webhook.id}`,
      );
      await worker.tick();
      const [row] = await deliveries(webhook.id);
      expect(row).toMatchObject({ status: "delivered", attempts: 2 });
      expect(rx.received).toHaveLength(1);
    });

    it("an endpoint under lease is skipped", async () => {
      const { webhook } = await createHook();
      await newComment();
      await w.t.db.execute(
        sql`update webhook_endpoint set lease_until = now() + interval '1 minute' where id = ${webhook.id}`,
      );
      expect(await worker.tick()).toBe(0);
      expect(rx.received).toHaveLength(0);
    });
  });

  describe("R-fixes: a dead endpoint", () => {
    it("a slow failing endpoint holds up only itself, then is paused instead of tried every tick (review S3)", async () => {
      const slow = await createHook({ url: `${rx.url}/hook` });
      await createHook({ url: `${rx2.url}/hook` });
      let slowAnswersAt = 0;
      rx.reply = () => {
        slowAnswersAt = Date.now() + 600;
        return { status: 500, delayMs: 600 };
      };
      const healthyAt: number[] = [];
      rx2.reply = () => {
        healthyAt.push(Date.now());
        return { status: 200 };
      };
      try {
        for (let i = 0; i < 3; i++) await newComment(`s3 ${i}`);
        await worker.tick();
        expect(rx.received).toHaveLength(1);
        expect(healthyAt).toHaveLength(3);
        // All three healthy deliveries went out while the slow receiver was still answering.
        expect(healthyAt[2]).toBeLessThan(slowAnswersAt);
        const [ep] = await w.t.db
          .select()
          .from(schema.webhookEndpoint)
          .where(eq(schema.webhookEndpoint.id, slow.webhook.id));
        expect(ep?.pausedUntil).not.toBeNull();
        // Its other rows are due, but the endpoint is paused: nothing is sent to it.
        await w.t.db.execute(
          sql`update webhook_delivery set next_attempt_at = now() where endpoint_id = ${slow.webhook.id} and status = 'pending'`,
        );
        expect(await worker.tick()).toBe(0);
        expect(rx.received).toHaveLength(1);
        // A test send still goes out while paused.
        const test = await w.call(w.users.owner, "POST", `${base()}/${slow.webhook.id}/test`);
        expect(test.status).toBe(200);
        expect(rx.received).toHaveLength(2);
        // After a success the pause is gone.
        rx.reply = () => ({ status: 200 });
        await dueNow(slow.webhook.id);
        await worker.tick();
        const [after] = await w.t.db
          .select()
          .from(schema.webhookEndpoint)
          .where(eq(schema.webhookEndpoint.id, slow.webhook.id));
        expect(after?.pausedUntil).toBeNull();
      } finally {
        rx2.reply = () => ({ status: 200, body: "ok" });
      }
    });

    it("a send that fails after the endpoint was turned off by hand is failed, not left pending (review N2)", async () => {
      const { webhook } = await createHook();
      rx.reply = () => ({ status: 500, delayMs: 300 });
      await newComment("in flight");
      const ticking = worker.tick();
      for (let i = 0; i < 50 && rx.received.length === 0; i++) {
        await new Promise((r) => setTimeout(r, 10));
      }
      expect(rx.received).toHaveLength(1);
      const off = await w.call(w.users.padmin, "PATCH", `${base()}/${webhook.id}`, {
        enabled: false,
      });
      expect(off.status).toBe(200);
      await ticking;
      const [row] = await deliveries(webhook.id);
      expect(row).toMatchObject({
        status: "failed",
        lastError: "endpoint disabled",
        responseStatus: 500,
      });
    });
  });

  describe("W11: test send and redeliver", () => {
    it("test send answers synchronously, also while disabled, and leaves the endpoint's health alone", async () => {
      const { webhook, secret } = await createHook();
      await w.call(w.users.owner, "PATCH", `${base()}/${webhook.id}`, { enabled: false });
      const res = await w.call(w.users.padmin, "POST", `${base()}/${webhook.id}/test`);
      expect(res.status).toBe(200);
      const { delivery } = (await res.json()) as { delivery: WebhookDelivery };
      expect(delivery).toMatchObject({
        eventType: "webhook.test",
        isTest: true,
        status: "delivered",
        responseStatus: 200,
        attempts: 1,
      });
      expect(rx.received).toHaveLength(1);
      const got = rx.received[0] as Received;
      expect(verifyWebhook(secret, got.headers as Record<string, string>, got.body)).toBe(true);
      expect(JSON.parse(got.body)).toMatchObject({
        type: "webhook.test",
        data: {
          project: { id: w.P1, name: "Shop" },
          endpoint: { id: webhook.id },
          message: "Test from Overmark",
        },
      });
      rx.reply = () => ({ status: 500 });
      const failed = (await (
        await w.call(w.users.padmin, "POST", `${base()}/${webhook.id}/test`)
      ).json()) as { delivery: WebhookDelivery };
      expect(failed.delivery).toMatchObject({ status: "failed", responseStatus: 500, attempts: 1 });
      const [ep] = await w.t.db
        .select()
        .from(schema.webhookEndpoint)
        .where(eq(schema.webhookEndpoint.id, webhook.id));
      expect(ep).toMatchObject({ consecutiveFailures: 0, failingSince: null, enabled: false });
    });

    it("redeliver copies message id and payload; refused while pending or disabled", async () => {
      const { webhook } = await createHook();
      rx.reply = () => ({ status: 500 });
      await newComment();
      const [pending] = await deliveries(webhook.id);
      const early = await w.call(
        w.users.owner,
        "POST",
        `${base()}/${webhook.id}/deliveries/${pending?.id}/redeliver`,
      );
      expect(early.status).toBe(409);
      await w.t.db.execute(
        sql`update webhook_delivery set status = 'failed' where id = ${pending?.id}`,
      );
      rx.reply = () => ({ status: 200 });
      const res = await w.call(
        w.users.owner,
        "POST",
        `${base()}/${webhook.id}/deliveries/${pending?.id}/redeliver`,
      );
      expect(res.status).toBe(201);
      const { delivery } = (await res.json()) as { delivery: WebhookDelivery };
      expect(delivery).toMatchObject({
        messageId: pending?.messageId,
        redeliveryOf: pending?.id,
        status: "pending",
      });
      await worker.tick();
      const rows = await deliveries(webhook.id);
      expect(rows[1]?.payload).toBe(rows[0]?.payload);
      expect(rx.received.at(-1)?.headers["webhook-id"]).toBe(pending?.messageId);
      await w.call(w.users.owner, "PATCH", `${base()}/${webhook.id}`, { enabled: false });
      expect(
        (
          await w.call(
            w.users.owner,
            "POST",
            `${base()}/${webhook.id}/deliveries/${pending?.id}/redeliver`,
          )
        ).status,
      ).toBe(409);
    });

    it("the delivery list filters by status and pages newest first without duplicates", async () => {
      const { webhook } = await createHook();
      for (let i = 0; i < 5; i++) await newComment(`p${i}`);
      await w.t.db.execute(sql`
        update webhook_delivery set status = 'failed'
        where id in (select id from webhook_delivery where endpoint_id = ${webhook.id} order by created_at limit 2)`);
      const get = async (q: string) =>
        (await (
          await w.call(w.users.owner, "GET", `${base()}/${webhook.id}/deliveries${q}`)
        ).json()) as {
          items: WebhookDelivery[];
          nextCursor: string | null;
        };
      expect((await get("?status=failed")).items).toHaveLength(2);
      expect((await get("?status=pending")).items).toHaveLength(3);
      const first = await get("?limit=2");
      const second = await get(`?limit=2&cursor=${first.nextCursor}`);
      const third = await get(`?limit=2&cursor=${second.nextCursor}`);
      const all = [...first.items, ...second.items, ...third.items].map((d) => d.id);
      expect(new Set(all).size).toBe(5);
      expect(third.nextCursor).toBeNull();
      expect(
        (await w.call(w.users.owner, "GET", `${base()}/${webhook.id}/deliveries?status=lost`))
          .status,
      ).toBe(400);
      expect(
        (await w.call(w.users.owner, "GET", `${base()}/${webhook.id}/deliveries?cursor=bad`))
          .status,
      ).toBe(400);
    });
  });

  describe("W12: rotation and reveal", () => {
    it("both signatures until the previous secret expires, then one", async () => {
      const { webhook, secret: old } = await createHook();
      const res = await w.call(w.users.owner, "POST", `${base()}/${webhook.id}/rotate-secret`, {});
      expect(res.status).toBe(200);
      expect(res.headers.get("cache-control")).toBe("no-store");
      const { webhook: rotated, secret: fresh } = (await res.json()) as {
        webhook: WebhookEndpoint;
        secret: string;
      };
      expect(fresh).not.toBe(old);
      expect(rotated.secretStart).toBe(fresh.slice(0, 12));
      const hours = (Date.parse(rotated.previousSecretExpiresAt ?? "") - Date.now()) / 3_600_000;
      expect(hours).toBeGreaterThan(23.9);
      expect(hours).toBeLessThanOrEqual(24);
      await newComment();
      await worker.tick();
      let got = rx.received[0] as Received;
      expect(String(got.headers["webhook-signature"]).split(" ")).toHaveLength(2);
      expect(verifyWebhook(old, got.headers as Record<string, string>, got.body)).toBe(true);
      expect(verifyWebhook(fresh, got.headers as Record<string, string>, got.body)).toBe(true);
      await w.t.db.execute(
        sql`update webhook_endpoint set previous_secret_expires_at = now() - interval '1 second' where id = ${webhook.id}`,
      );
      await newComment();
      await worker.tick();
      got = rx.received[1] as Received;
      expect(String(got.headers["webhook-signature"]).split(" ")).toHaveLength(1);
      expect(verifyWebhook(old, got.headers as Record<string, string>, got.body)).toBe(false);
      expect(verifyWebhook(fresh, got.headers as Record<string, string>, got.body)).toBe(true);
    });

    it("keepPreviousForHours: 0 stops the old secret at once; above 72 is refused", async () => {
      const { webhook, secret: old } = await createHook();
      const res = await w.call(w.users.owner, "POST", `${base()}/${webhook.id}/rotate-secret`, {
        keepPreviousForHours: 0,
      });
      const { webhook: rotated, secret: fresh } = (await res.json()) as {
        webhook: WebhookEndpoint;
        secret: string;
      };
      expect(rotated.previousSecretExpiresAt).toBeNull();
      await newComment();
      await worker.tick();
      const got = rx.received[0] as Received;
      expect(verifyWebhook(old, got.headers as Record<string, string>, got.body)).toBe(false);
      expect(verifyWebhook(fresh, got.headers as Record<string, string>, got.body)).toBe(true);
      expect(
        (
          await w.call(w.users.owner, "POST", `${base()}/${webhook.id}/rotate-secret`, {
            keepPreviousForHours: 73,
          })
        ).status,
      ).toBe(400);
    });

    it("reveal returns the secret with no-store and writes an audit row", async () => {
      const { webhook, secret } = await createHook();
      // Review O3: a POST through write(); a GET no longer reveals, and a cross-site POST is refused.
      const get = await w.call(w.users.padmin, "GET", `${base()}/${webhook.id}/secret`);
      expect(get.status).toBe(404);
      expect(await get.text()).not.toContain(secret.slice(6));
      const foreign = await w.call(
        w.users.padmin,
        "POST",
        `${base()}/${webhook.id}/secret`,
        undefined,
        { origin: "https://evil.test" },
      );
      expect(foreign.status).toBe(403);
      const res = await w.call(w.users.padmin, "POST", `${base()}/${webhook.id}/secret`);
      expect(res.status).toBe(200);
      expect(res.headers.get("cache-control")).toBe("no-store");
      expect(((await res.json()) as { secret: string }).secret).toBe(secret);
      const audits = await w.t.db
        .select()
        .from(schema.auditLog)
        .where(
          and(
            eq(schema.auditLog.targetId, webhook.id),
            eq(schema.auditLog.action, "webhook.secret_reveal"),
          ),
        );
      expect(audits).toHaveLength(1);
      expect(audits[0]).toMatchObject({ actorId: w.users.padmin.userId, projectId: w.P1 });
      expect(JSON.stringify(audits[0]?.meta)).not.toContain(secret.slice(6));
    });
  });

  describe("W13: retention and cascades", () => {
    it("cleanup deletes finished rows older than 30 days only", async () => {
      const { webhook } = await createHook();
      for (let i = 0; i < 4; i++) await newComment(`r${i}`);
      const rows = await deliveries(webhook.id);
      const set = (id: string | undefined, status: string, age: string) =>
        w.t.db.execute(
          sql`update webhook_delivery set status = ${status}, created_at = now() - ${age}::interval where id = ${id}`,
        );
      await set(rows[0]?.id, "delivered", "31 days");
      await set(rows[1]?.id, "failed", "31 days");
      await set(rows[2]?.id, "pending", "31 days");
      await set(rows[3]?.id, "delivered", "29 days");
      expect(await worker.cleanup()).toBe(2);
      expect((await deliveries(webhook.id)).map((d) => d.id)).toEqual([rows[2]?.id, rows[3]?.id]);
    });

    it("cleanup deletes in batches until nothing old is left (review N8)", async () => {
      const { webhook } = await createHook();
      for (let i = 0; i < 5; i++) await newComment(`b${i}`);
      await w.t.db.execute(sql`
        update webhook_delivery set status = 'delivered', created_at = now() - interval '31 days'
        where endpoint_id = ${webhook.id}`);
      const small = createWebhookWorker({
        db: w.t.db,
        logger,
        config: w.t.config,
        resolve,
        cleanupBatch: 2,
      });
      expect(await small.cleanup()).toBe(5);
      expect(await deliveries(webhook.id)).toEqual([]);
      await small.stop();
    });

    it("deleting the project removes its endpoints and deliveries", async () => {
      const { insertProject } = await import("../test/helpers");
      const pid = await insertProject(w.t.db, w.O1, "Temp");
      const { webhook } = await createHook({}, pid);
      await w.t.db.insert(schema.webhookDelivery).values({
        id: `d_${webhook.id}`,
        messageId: "msg_x",
        endpointId: webhook.id,
        projectId: pid,
        eventType: "webhook.test",
        payload: "{}",
      });
      expect((await w.call(w.users.owner, "DELETE", `/projects/${pid}`)).status).toBe(204);
      expect(
        await w.t.db
          .select()
          .from(schema.webhookEndpoint)
          .where(eq(schema.webhookEndpoint.id, webhook.id)),
      ).toHaveLength(0);
      expect(await deliveries(webhook.id)).toHaveLength(0);
    });
  });

  describe("W14: AUTH_SECRET changed", () => {
    it("deliveries fail with `secret unreadable` until the secret is rotated", async () => {
      const { webhook } = await createHook();
      await w.t.db
        .update(schema.webhookEndpoint)
        .set({
          secretEnc: encryptSecret("another-secret-".padEnd(48, "y"), webhook.id, "whsec_AAAA"),
        })
        .where(eq(schema.webhookEndpoint.id, webhook.id));
      await newComment();
      await worker.tick();
      expect(rx.received).toHaveLength(0);
      let [row] = await deliveries(webhook.id);
      expect(row).toMatchObject({ status: "pending", lastError: "secret unreadable" });
      expect((await w.call(w.users.owner, "POST", `${base()}/${webhook.id}/secret`)).status).toBe(
        409,
      );
      const rotated = (await (
        await w.call(w.users.owner, "POST", `${base()}/${webhook.id}/rotate-secret`, {})
      ).json()) as {
        webhook: WebhookEndpoint;
        secret: string;
      };
      // The unreadable old secret is dropped, not kept for a grace period.
      expect(rotated.webhook.previousSecretExpiresAt).toBeNull();
      await dueNow(webhook.id);
      await worker.tick();
      [row] = await deliveries(webhook.id);
      expect(row?.status).toBe("delivered");
      const got = rx.received[0] as Received;
      expect(verifyWebhook(rotated.secret, got.headers as Record<string, string>, got.body)).toBe(
        true,
      );
    });
  });

  it("the listener runs only on `tx` (guardTransactions is on) and a worker in the app is poked", async () => {
    // createWorld uses guardTransactions: true; every comment write above ran the listener. A
    // started worker sends without a manual tick.
    const started = createWebhookWorker({
      db: w.t.db,
      logger,
      config: w.t.config,
      resolve,
      tickMs: 60_000,
    });
    const app = createApp({
      db: w.t.db,
      auth: w.t.auth,
      config: w.t.config,
      mailer: w.t.mailer,
      journal: [],
      paths: (await import("../test/harness")).fixturePaths(),
      logger,
      events: w.t.events,
      webhooks: { worker: started, resolve },
    });
    expect(app).toBeTruthy();
    started.start();
    try {
      await createHook();
      await newComment("poked");
      const deadline = Date.now() + 5000;
      while (rx.received.length === 0 && Date.now() < deadline)
        await new Promise((r) => setTimeout(r, 50));
      expect(rx.received).toHaveLength(1);
    } finally {
      await started.stop();
      // Give the registry back to the test worker.
      swapWorker();
    }
  });
});
