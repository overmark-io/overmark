import { schema } from "@overmark/db";
import { READ_ONLY } from "@overmark/shared";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { billingEnv } from "../../test/cloud";
import { createTestApp } from "../../test/harness";
import { insertInvite } from "../../test/helpers";
import { makePng } from "../../test/images";
import {
  createWorld,
  postComment,
  publicKeyOf,
  seedComments,
  setAccess,
  uploadCall,
  uploadImage,
  widgetCall,
} from "../../test/world";
import { databaseReachable } from "../../test-db";

// Match Hono's full method + pattern, including the non-v1 form endpoints. ALL
// registrations include middleware and the auth/MCP dispatchers. The widget session
// route is blocked for guest creation only; authentication itself stays available.
const blockedRoutes = [
  "PATCH /api/v1/comments/:commentId",
  "PATCH /api/v1/comments/:commentId/replies/:replyId",
  "PATCH /api/v1/organizations/:orgId",
  "PATCH /api/v1/projects/:projectId",
  "PATCH /api/v1/projects/:projectId/members/:userId",
  "PATCH /api/v1/projects/:projectId/webhooks/:webhookId",
  "PATCH /api/v1/w/:publicKey/comments/:commentId",
  "PATCH /api/v1/w/:publicKey/comments/:commentId/replies/:replyId",
  "POST /api/v1/comments/:commentId/replies",
  "POST /api/v1/invites/accept",
  "POST /api/v1/invites/guest",
  "POST /api/v1/organizations/:orgId/api-keys",
  "POST /api/v1/organizations/:orgId/invites",
  "POST /api/v1/organizations/:orgId/projects",
  "POST /api/v1/projects/:projectId/comments",
  "POST /api/v1/projects/:projectId/invites",
  "POST /api/v1/projects/:projectId/uploads",
  "POST /api/v1/projects/:projectId/webhooks",
  "POST /api/v1/projects/:projectId/webhooks/:webhookId/deliveries/:deliveryId/redeliver",
  "POST /api/v1/projects/:projectId/webhooks/:webhookId/rotate-secret",
  "POST /api/v1/projects/:projectId/webhooks/:webhookId/test",
  "POST /api/v1/w/:publicKey/comments",
  "POST /api/v1/w/:publicKey/comments/:commentId/replies",
  "POST /api/v1/w/:publicKey/guest/email-link",
  "POST /api/v1/w/:publicKey/session",
  "POST /api/v1/w/:publicKey/uploads",
  "POST /guest/email",
  "POST /guest/email/confirm",
  "PUT /api/v1/comments/:commentId/follow",
  "PUT /api/v1/organizations/:id/branding/logo",
  "PUT /api/v1/organizations/:orgId/branding",
  "PUT /api/v1/projects/:id/branding/logo",
  "PUT /api/v1/projects/:projectId/branding",
  "PUT /api/v1/w/:publicKey/comments/:commentId/follow",
];
const allowedRoutes = [
  "ALL /*",
  "ALL /api/*",
  "ALL /api/auth/*",
  "ALL /api/v1/*",
  "ALL /api/v1/invites/*",
  "ALL /api/v1/organizations/:id/branding/logo",
  "ALL /api/v1/projects/:id/branding/logo",
  "ALL /api/v1/w/:publicKey/*",
  "ALL /guest/email",
  "ALL /guest/email/confirm",
  "ALL /mcp",
  "ALL /mcp/*",
  "ALL /unsubscribe",
  "ALL /widget/connect",
  "ALL /widget/connect/*",
  "DELETE /api/v1/comments/:commentId",
  "DELETE /api/v1/comments/:commentId/follow",
  "DELETE /api/v1/comments/:commentId/replies/:replyId",
  "DELETE /api/v1/comments/:commentId/screenshot",
  "DELETE /api/v1/me/sessions/:sessionId",
  "DELETE /api/v1/me/widget-sessions/:id",
  "DELETE /api/v1/organizations/:id/branding/logo",
  "DELETE /api/v1/organizations/:orgId",
  "DELETE /api/v1/organizations/:orgId/api-keys/:keyId",
  "DELETE /api/v1/organizations/:orgId/invites/:inviteId",
  "DELETE /api/v1/organizations/:orgId/members/:userId",
  "DELETE /api/v1/projects/:id/branding/logo",
  "DELETE /api/v1/projects/:projectId",
  "DELETE /api/v1/projects/:projectId/guests/:guestId",
  "DELETE /api/v1/projects/:projectId/invites/:inviteId",
  "DELETE /api/v1/projects/:projectId/members/:userId",
  "DELETE /api/v1/projects/:projectId/webhooks/:webhookId",
  "DELETE /api/v1/w/:publicKey/comments/:commentId",
  "DELETE /api/v1/w/:publicKey/comments/:commentId/follow",
  "DELETE /api/v1/w/:publicKey/comments/:commentId/replies/:replyId",
  "DELETE /api/v1/w/:publicKey/comments/:commentId/screenshot",
  "DELETE /api/v1/w/:publicKey/session",
  "PATCH /api/v1/instance/organizations/:orgId/billing",
  "PATCH /api/v1/instance/settings",
  "POST /api/auth/magic-link/verify",
  "POST /api/auth/verify-email",
  "POST /api/billing/polar/webhook",
  "POST /api/v1/comments/:commentId/read",
  "POST /api/v1/instance/transfer",
  "POST /api/v1/instance/users/lookup",
  "POST /api/v1/invites/lookup",
  "POST /api/v1/organizations",
  "POST /api/v1/organizations/:orgId/billing/checkout",
  "POST /api/v1/organizations/:orgId/billing/plan",
  "POST /api/v1/organizations/:orgId/billing/portal",
  "POST /api/v1/organizations/:orgId/transfer",
  "POST /api/v1/projects/:projectId/webhooks/:webhookId/secret",
  "POST /api/v1/w/:publicKey/comments/:commentId/read",
  "POST /unsubscribe",
  "POST /widget/connect",
  "POST /widget/connect/magic",
  "POST /widget/connect/sign-in",
  "POST /widget/connect/sign-out",
  "PUT /api/v1/me/notifications",
];

describe.skipIf(!(await databaseReachable()))("read-only organizations", () => {
  it("classifies every registered mutating route", async () => {
    const t = await createTestApp({ env: billingEnv, email: true });
    try {
      const routes = new Set(
        t.app.routes
          .filter((r) => !["GET", "HEAD", "OPTIONS"].includes(r.method))
          .map((r) => `${r.method} ${r.path}`),
      );
      expect([...routes].sort()).toEqual([...blockedRoutes, ...allowedRoutes].sort());
    } finally {
      await t.close();
    }
  });
  it("classifies every permission; mixed permissions also allow reads and deletes", () => {
    expect(
      Object.entries(READ_ONLY)
        .filter(([, v]) => v === "allowed")
        .map(([k]) => k)
        .sort(),
    ).toEqual(
      [
        "instance.settings.read",
        "instance.settings.update",
        "instance.transfer",
        "instance.org.list",
        "instance.audit.read",
        "org.create",
        "org.read",
        "org.delete",
        "org.transfer",
        "org.billing",
        "org.member.read",
        "org.audit.read",
        "project.read",
        "project.people.read",
        "project.delete",
        "comment.read",
        "comment.read.all",
      ].sort(),
    );
  });
  it.each([true, false])("mutation matrix with billing %s", async (billing) => {
    const w = await createWorld();
    try {
      const {
        call,
        P1,
        O1,
        users: { owner, orgAdmin, rep },
      } = w;
      const comments = await seedComments(w);
      const org = `/organizations/${O1}`,
        project = `/projects/${P1}`,
        thread = `/comments/${comments.rep}`;
      const raw = makePng(64, 64);
      const uploadId = await uploadImage(w, owner, P1, raw);
      const text = { body: "Feedback", url: "https://shop.test/" };
      const screenshot = await postComment(w, owner, P1, { ...text, screenshot: { uploadId } });
      const reply = await call(owner, "POST", `${thread}/replies`, { body: "Reply" });
      const replyPath = `${thread}/replies/${((await reply.json()) as { reply: { id: string } }).reply.id}`;
      const hook = { url: "https://1.1.1.1/notify", events: ["comment.created"] };
      const hooks = `${project}/webhooks`;
      const created = await call(owner, "POST", hooks, hook);
      const hookPath = `${hooks}/${((await created.json()) as { webhook: { id: string } }).webhook.id}`;
      const token = await insertInvite(w.t.db, {
        organizationId: O1,
        projectId: P1,
        role: "reporter",
      });
      const join = await insertInvite(w.t.db, { organizationId: O1 });
      const pk = await publicKeyOf(w, P1);
      await setAccess(w, P1, { whoCanComment: "anyone" });
      if (billing) {
        await w.t.db
          .insert(schema.organizationBilling)
          .values({ organizationId: O1, status: "ended", endedAt: new Date() });
        w.t = w.t.rebuild({ env: billingEnv });
      }
      if (billing) {
        const path = `${org}/export`;
        expect((await call(orgAdmin, "GET", path)).status).toBe(403);
        expect((await call(w.keys.rw, "GET", path)).status).toBe(403);
        const exported = await (await call(owner, "GET", path)).json();
        expect(exported).toMatchObject({
          organization: { id: O1 },
          projects: expect.arrayContaining([expect.objectContaining({ id: P1 })]),
          members: expect.any(Array),
          comments: expect.any(Array),
          replies: expect.any(Array),
          guests: expect.any(Array),
          auditLog: expect.any(Array),
          screenshots: [
            expect.objectContaining({ id: uploadId, path: `/api/v1/attachments/${uploadId}` }),
          ],
        });
        expect(JSON.stringify(exported)).not.toMatch(/token_hash|storage_key/);
      }
      const mutations: [string, string, unknown?][] = [
        ["PATCH", org, { name: "Rename" }],
        ["PUT", `${org}/branding`, { brandName: "Acme" }],
        ["POST", `${org}/projects`, { name: "New project" }],
        ["POST", `${org}/api-keys`, { name: "Another" }],
        ["POST", `${org}/invites`, { type: "link", role: "admin" }],
        ["POST", `${project}/invites`, { type: "link", role: "reporter" }],
        ["PATCH", project, { name: "New name" }],
        ["PUT", `${project}/branding`, { brandName: "Brand" }],
        ["PATCH", `${project}/members/${rep.userId}`, { role: "moderator" }],
        ["POST", `${project}/comments`, text],
        ["PATCH", thread, { body: "Edited" }],
        ["PATCH", thread, { status: "resolved" }],
        ["PATCH", thread, { assigneeId: rep.userId }],
        ["POST", `${thread}/replies`, { body: "Reply" }],
        ["PATCH", replyPath, { body: "Edit" }],
        ["PUT", `${thread}/follow`],
        ["POST", hooks, { ...hook, url: "https://1.1.1.1/new" }],
        ["PATCH", hookPath, { description: "Edited" }],
        ["POST", `${hookPath}/rotate-secret`, {}],
      ];
      const check = async (response: Response, what: string, widget = false) => {
        if (!billing) {
          expect(response.ok, `${what} ${response.status}`).toBe(true);
          return;
        }
        expect(response.status, what).toBe(402);
        expect(await response.json()).toMatchObject({
          error: {
            code: widget ? "plan_limit_reached" : "subscription_required",
            details: { reason: "no_plan" },
          },
        });
      };
      for (const [method, path, body] of mutations)
        await check(await call(owner, method, path, body), `${method} ${path}`);
      if (billing) {
        await check(await call(owner, "POST", `${hookPath}/test`), "Test");
        await check(await call(owner, "POST", `${hookPath}/deliveries/abc/redeliver`), "Redeliver");
      }
      await check(
        await call(w.users.stranger, "POST", "/invites/accept", { token: join }),
        "Accept",
      );
      await check(await call(null, "POST", "/invites/guest", { token, name: "Guest" }), "Guest");
      await check(await call(w.keys.rw, "PATCH", thread, { status: "resolved" }), "API key");
      await check(await uploadCall(w, owner, P1, raw), "Screenshot");
      for (const scope of [org, project])
        await check(
          await w.t.request(`/api/v1${scope}/branding/logo`, {
            method: "PUT",
            headers: { authorization: `Bearer ${owner.bearer}`, "content-type": "image/png" },
            body: Buffer.from(raw),
          }),
          "Logo",
        );
      const widget = (method: string, path: string, body?: unknown) =>
        widgetCall(w, pk, "https://shop.test", w.guests.p1.token, method, path, body);
      await check(await widget("POST", "/guest/email-link"), "Guest email link", true);
      await check(
        await w.t.request(`/api/v1/w/${pk}/uploads`, {
          method: "POST",
          headers: {
            origin: "https://shop.test",
            authorization: `Bearer ${w.guests.p1.token}`,
            "content-type": "image/png",
          },
          body: Buffer.from(raw),
        }),
        "Widget upload",
        true,
      );
      const own = `/comments/${comments.guest}`;
      expect((await widget("GET", own)).status).toBe(200);
      for (const [method, path, body] of [
        ["POST", "/comments", text],
        ["POST", `${own}/replies`, { body: "Reply" }],
        ["PATCH", own, { body: "Updated" }],
        ["PUT", `${own}/follow`, undefined],
      ] as const)
        await check(await widget(method, path, body), `Widget ${path}`, true);
      await check(
        await widgetCall(w, pk, "https://shop.test", null, "POST", "/session", {
          name: "Public guest",
        }),
        "Guest registration",
        true,
      );
      if (!billing) {
        for (let i = 0; i < 6; i++)
          expect((await call(owner, "POST", `${org}/projects`, { name: `More ${i}` })).status).toBe(
            201,
          );
        expect(await w.t.db.select().from(schema.organizationBilling)).toHaveLength(0);
        expect(await w.t.db.select().from(schema.billingTrial)).toHaveLength(0);
      }
      const allowed: [string, string, unknown?][] = [
        ["GET", thread],
        ["POST", `${thread}/read`, {}],
        ["DELETE", `${thread}/follow`],
        ["POST", `${hookPath}/secret`],
        ["DELETE", hookPath],
        ["DELETE", replyPath],
        ["DELETE", `/comments/${screenshot}/screenshot`],
        ["DELETE", thread],
        ["DELETE", `${project}/guests/${w.guests.p1.id}`],
        ["DELETE", `${project}/members/${rep.userId}`],
        ["DELETE", `${project}/invites/${w.invites.p1}`],
        ["DELETE", `${org}/invites/${w.invites.o1}`],
        ["DELETE", `${org}/api-keys/${w.keyIds.rw}`],
        ["DELETE", `${project}/branding/logo`],
        ["DELETE", `${org}/branding/logo`],
        ["DELETE", project],
        ["POST", `${org}/transfer`, { userId: orgAdmin.userId }],
        ["DELETE", `${org}/members/${owner.userId}`],
      ];
      for (const [method, path, body] of allowed) {
        const r = await call(owner, method, path, body);
        expect(r.ok, `${method} ${path} ${r.status}`).toBe(true);
      }
      expect((await call(orgAdmin, "DELETE", org)).status).toBe(204);
      expect(
        await w.t.db
          .select()
          .from(schema.organizationBilling)
          .where(eq(schema.organizationBilling.organizationId, O1)),
      ).toHaveLength(0);
    } finally {
      await w.t.close();
    }
  });
});
