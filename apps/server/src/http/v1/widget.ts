import {
  ApiError,
  can,
  createCommentBody,
  markReadBody,
  normalizePageUrl,
  parseProjectSettings,
  replyBody,
  updateCommentBody,
  type WidgetConfig,
  type WidgetSession,
  widgetListQuery,
  widgetSessionBody,
} from "@overmark/shared";
import type { Context } from "hono";
import { Hono } from "hono";
import { resolveActor } from "../../auth/actor";
import { trustedOrigins } from "../../auth/auth";
import { safeError } from "../../safe-error";
import type { LoadedProject } from "../../services/access";
import { resolveBranding } from "../../services/branding";
import { isPublicGuest } from "../../services/comments/people";
import * as guestEmail from "../../services/guest-email";
import { createPublicGuest } from "../../services/guests";
import { createOriginNotes } from "../../services/installs";
import * as invites from "../../services/invites";
import * as widgetConnect from "../../services/widget-connect";
import { clientIp } from "../client-ip";
import { pathId, type V1Env, type Who, who, write, writeBytes } from "../middleware";
import { widgetCors } from "../widget-cors";
import * as h from "./comment-handlers";
import type { V1Deps } from "./context";
import * as uploads from "./uploads";

// The widget API (comments design §8.2), under /api/v1/w/:publicKey. The router sets
// `bearerOnly` before anything else, so a cookie never authenticates here and the CSRF branch
// never runs; `widgetCors` then loads the project by public key and checks the Origin. Handlers
// are the REST ones with the widget's project in `ctx`, so a thread of another project is 404.

type C = Context<V1Env>;

const SAFE = new Set(["GET", "HEAD", "OPTIONS"]);

export function widgetRoutes(deps: V1Deps) {
  const app = new Hono<V1Env>();
  const ip = (c: C) => clientIp(c, deps.config.trustedProxyHops) ?? "unknown";
  const originNotes = createOriginNotes();

  app.use("/w/:publicKey/*", async (c, next) => {
    c.set("bearerOnly", true);
    await next();
  });
  app.use("/w/:publicKey/*", widgetCors(deps));
  app.use("/w/:publicKey/*", async (c, next) => {
    if (!SAFE.has(c.req.method)) deps.limiter.hit("widgetWriteIp", ip(c));
    await next();
  });

  const project = (c: C): LoadedProject => {
    const p = c.get("widgetProject");
    if (!p) throw new Error("widget route without widgetCors");
    return p;
  };

  /**
   * After `who()`: a guest of another project → 401; a widget token of another project or
   * another origin → 401; a user without `project.read` here → 403; anonymous → 401.
   */
  const bound = (c: C, w: Who): h.ProjectCtx => {
    const p = project(c);
    const ws = w.resolved.widgetSession;
    if (ws) {
      const origin = c.get("widgetOrigin");
      if (ws.projectId !== p.row.id || !origin || ws.origin !== origin.origin) {
        throw new ApiError("unauthenticated", "This widget session is for another site.");
      }
    }
    switch (w.actor.type) {
      case "anonymous":
        throw new ApiError("unauthenticated", "Open a widget session first.");
      case "guest":
        if (w.actor.projectId !== p.row.id) {
          throw new ApiError("unauthenticated", "This guest token is for another project.");
        }
        break;
      case "user":
        if (!can(w.actor, "project.read", p.resource).allowed) {
          throw new ApiError("forbidden", "You do not have access to this project.");
        }
        break;
      case "api_key":
        throw new ApiError("forbidden", "API keys cannot use the widget API.");
    }
    return { w, project: p };
  };

  const read = async (c: C) => bound(c, await who(c, deps));

  app.get("/w/:publicKey/config", async (c) => {
    const p = project(c);
    const settings = parseProjectSettings(p.row.settings);
    const branding = await resolveBranding(
      deps.db,
      { organizationId: p.row.organizationId, projectId: p.row.id },
      { publicUrl: deps.config.publicUrl },
    );
    const body: WidgetConfig = {
      project: { id: p.row.id, name: p.row.name },
      settings: {
        triggers: settings.triggers,
        access: { whoCanComment: settings.access.whoCanComment },
        captcha: {
          required: settings.access.whoCanComment === "anyone" && settings.access.captcha,
          provider: deps.captcha.provider,
          siteKey: deps.captcha.siteKey,
        },
        // Screenshots stop while storage is down; widgets see it within the minute (§3.8).
        capture: {
          screenshots: settings.capture.screenshots && deps.storage.state().state === "ok",
          console: settings.capture.console,
          maskInputs: settings.capture.maskInputs,
        },
      },
      branding: { brandName: branding.brandName, color: branding.color, logoUrl: branding.logoUrl },
    };
    c.header("Cache-Control", "public, max-age=60");
    // Dashboard design SA7: an allowed site (not the instance itself) loaded the widget. Never
    // awaited: the answer does not wait for it and it runs in no transaction.
    const origin = c.get("widgetOrigin");
    if (origin?.origin && !origin.own) {
      originNotes.note(deps.db, p.row.id, origin.origin)?.catch((error: unknown) => {
        deps.logger.warn({ err: safeError(error) }, "could not record where the widget was seen");
      });
    }
    return c.json(body);
  });

  app.post("/w/:publicKey/session", async (c) => {
    const { w, body } = await write(c, deps, widgetSessionBody);
    const p = project(c);
    if ("inviteToken" in body) {
      if (w.actor.type !== "anonymous") {
        throw new ApiError("validation", "Send no Authorization header to join with an invite.");
      }
      deps.limiter.hit("inviteAccept", ip(c));
      deps.limiter.hit("widgetSessionIp", ip(c));
      const origin = c.get("widgetOrigin");
      const created = await invites.joinAsGuest(deps, body.inviteToken, body.name, {
        origin: origin?.origin ?? null,
        ownOrigins: trustedOrigins(deps.config),
        ip: w.ip,
        projectId: p.row.id,
      });
      return c.json(guestSession(p, created.guest, created.token), 201);
    }
    if ("name" in body) {
      if (w.actor.type !== "anonymous") {
        throw new ApiError("validation", "Send no Authorization header to register.");
      }
      const settings = parseProjectSettings(p.row.settings);
      if (settings.access.whoCanComment !== "anyone") {
        throw new ApiError("forbidden", "This project accepts comments from invited people only.");
      }
      // Per address in front, so failed attempts stay bounded; the per-project budget only
      // after the captcha passed, so bots failing it cannot lock real visitors out (review L1).
      deps.limiter.hit("widgetSessionIp", ip(c));
      if (settings.access.captcha) {
        const ok = await deps.captcha.verify({
          token: body.captchaToken,
          ip: w.ip,
          projectId: p.row.id,
        });
        if (!ok) throw new ApiError("captcha_required", "Solve the captcha to continue.");
      }
      deps.limiter.hit("widgetGuestsProject", p.row.id);
      const created = await createPublicGuest(deps.db, p.row.id, body.name, deps.config.billing);
      return c.json(guestSession(p, created.guest, created.token, true), 201);
    }
    if ("connectCode" in body) {
      if (w.actor.type !== "anonymous") {
        throw new ApiError("validation", "Send no Authorization header to sign in.");
      }
      deps.limiter.hit("widgetConnectIp", ip(c));
      const origin = c.get("widgetOrigin");
      if (!origin?.origin) {
        throw new ApiError("origin_not_allowed", "This site is not allowed for this project.");
      }
      const { token } = await widgetConnect.redeem(deps.db, {
        code: body.connectCode,
        projectId: p.row.id,
        origin: origin.origin,
      });
      // Resolved like any later request, so the answer is exactly what the token can do.
      const resolved = await resolveActor(deps, new Headers({ authorization: `Bearer ${token}` }), {
        widget: true,
      });
      const ctx = bound(c, { resolved, actor: resolved.actor, label: resolved.label, ip: w.ip });
      return c.json({ ...identify(ctx), token }, 201);
    }
    const ctx = bound(c, w);
    return c.json(identify(ctx));
  });

  /** Sign-out: a widget token ends; anything else has nothing to end here. */
  app.delete("/w/:publicKey/session", async (c) => {
    const { w } = await write(c, deps, null);
    const ws = w.resolved.widgetSession;
    if (ws) {
      bound(c, w);
      await widgetConnect.end(deps.db, ws.id);
    }
    return c.body(null, 204);
  });

  /** `{}` with a bearer: who holds it, with what they can do here. */
  function identify(ctx: h.ProjectCtx): WidgetSession {
    const { actor, resolved } = ctx.w;
    const r = ctx.project.resource;
    // The name is the one `who()` just read: the user's name, or the guest's (its label).
    const me =
      actor.type === "user"
        ? { type: "user" as const, id: actor.userId, name: resolved.user?.name ?? "" }
        : actor.type === "guest"
          ? { type: "guest" as const, id: actor.guestId, name: resolved.label ?? "" }
          : null;
    if (!me) throw new ApiError("unauthenticated", "Open a widget session first.");
    const decision = can(actor, "comment.read", r);
    const role =
      decision.allowed && decision.role !== null
        ? decision.role
        : actor.type === "guest"
          ? "reporter"
          : "none";
    return {
      actor: { type: me.type, id: me.id, name: me.name, role },
      token: null,
      project: { id: ctx.project.row.id, name: ctx.project.row.name },
      can: {
        comment: can(actor, "comment.create", r).allowed,
        moderate: can(actor, "comment.moderate", r).allowed,
        seeAll: can(actor, "comment.read.all", r).allowed,
        mention: !isPublicGuest(actor),
      },
      expiresAt: resolved.widgetSession?.expiresAt.toISOString() ?? null,
    };
  }

  function guestSession(
    p: LoadedProject,
    guest: { id: string; name: string },
    token: string,
    isPublic = false,
  ): WidgetSession {
    const actor = {
      type: "guest" as const,
      guestId: guest.id,
      projectId: p.row.id,
      organizationId: p.row.organizationId,
      userId: null,
    };
    return {
      actor: { type: "guest", id: guest.id, name: guest.name, role: "reporter" },
      token,
      project: { id: p.row.id, name: p.row.name },
      can: {
        comment: true,
        moderate: false,
        seeAll: can(actor, "comment.read.all", p.resource).allowed,
        mention: !isPublic,
      },
      expiresAt: null,
    };
  }

  /**
   * A one-time code that opens the guest email page (notifications design §4.2 step 1). Guests
   * only; works with email off (the page explains).
   */
  app.post("/w/:publicKey/guest/email-link", async (c) => {
    const { w } = await write(c, deps, null);
    const ctx = bound(c, w);
    if (ctx.w.actor.type !== "guest") {
      throw new ApiError("forbidden", "Only guests add an address here.");
    }
    deps.limiter.hit("guestEmailLink", ctx.w.actor.guestId);
    const code = await guestEmail.createCode(
      deps.db,
      ctx.w.actor.guestId,
      deps.config.billing && { id: ctx.project.row.organizationId, context: deps.config.billing },
    );
    return c.json({ url: `${deps.config.publicUrl}/guest/email?code=${code}` }, 201);
  });

  app.get("/w/:publicKey/comments", async (c) =>
    h.listComments(c, deps, await read(c), widgetListQuery),
  );

  app.post("/w/:publicKey/comments", async (c) => {
    const { w, body } = await write(c, deps, createCommentBody);
    const ctx = bound(c, w);
    // The page must be on the site the request comes from (unless it comes from the instance).
    const origin = c.get("widgetOrigin");
    if (origin && !origin.own) {
      const page = normalizePageUrl(body.url);
      if (!page || page.origin !== origin.origin) {
        throw new ApiError("validation", "The page URL must be on the site sending the request.", {
          issues: [{ path: ["url"], message: "not the requesting site" }],
        });
      }
    }
    return h.createComment(c, deps, ctx, body);
  });

  app.get("/w/:publicKey/comments/:commentId", async (c) =>
    h.getComment(c, deps, await read(c), pathId(c, "commentId")),
  );

  app.patch("/w/:publicKey/comments/:commentId", async (c) => {
    const { w, body } = await write(c, deps, updateCommentBody);
    return h.updateComment(c, deps, bound(c, w), pathId(c, "commentId"), body);
  });

  app.delete("/w/:publicKey/comments/:commentId", async (c) => {
    const { w } = await write(c, deps, null);
    return h.deleteComment(c, deps, bound(c, w), pathId(c, "commentId"));
  });

  app.post("/w/:publicKey/comments/:commentId/replies", async (c) => {
    const { w, body } = await write(c, deps, replyBody);
    return h.createReply(c, deps, bound(c, w), pathId(c, "commentId"), body.body);
  });

  app.patch("/w/:publicKey/comments/:commentId/replies/:replyId", async (c) => {
    const { w, body } = await write(c, deps, replyBody);
    return h.updateReply(
      c,
      deps,
      bound(c, w),
      pathId(c, "commentId"),
      pathId(c, "replyId"),
      body.body,
    );
  });

  app.delete("/w/:publicKey/comments/:commentId/replies/:replyId", async (c) => {
    const { w } = await write(c, deps, null);
    return h.deleteReply(c, deps, bound(c, w), pathId(c, "commentId"), pathId(c, "replyId"));
  });

  app.put("/w/:publicKey/comments/:commentId/follow", async (c) => {
    const { w } = await write(c, deps, null);
    return h.follow(c, deps, bound(c, w), pathId(c, "commentId"));
  });

  app.delete("/w/:publicKey/comments/:commentId/follow", async (c) => {
    const { w } = await write(c, deps, null);
    return h.unfollow(c, deps, bound(c, w), pathId(c, "commentId"));
  });

  app.post("/w/:publicKey/comments/:commentId/read", async (c) => {
    const { w, body } = await write(c, deps, markReadBody);
    return h.read(c, deps, bound(c, w), pathId(c, "commentId"), body);
  });

  app.post("/w/:publicKey/uploads", uploads.uploadBody(deps), async (c) => {
    const { w, bytes, type } = await writeBytes(c, deps, uploads.UPLOAD_BODY);
    return uploads.upload(c, deps, bound(c, w), bytes, type);
  });

  app.get("/w/:publicKey/attachments/:attachmentId", async (c) =>
    uploads.serve(c, deps, await read(c), pathId(c, "attachmentId"), "widget"),
  );

  app.delete("/w/:publicKey/comments/:commentId/screenshot", async (c) => {
    const { w } = await write(c, deps, null);
    return uploads.removeScreenshot(c, deps, bound(c, w), pathId(c, "commentId"));
  });

  app.get("/w/:publicKey/people", async (c) => h.people(c, deps, await read(c)));

  app.get("/w/:publicKey/inbox", async (c) => h.inboxList(c, deps, await read(c)));

  app.get("/w/:publicKey/inbox/counts", async (c) => h.inboxCounts(c, deps, await read(c)));

  app.all("/w/:publicKey/*", () => {
    throw new ApiError("not_found", "No such widget route.");
  });

  return app;
}
