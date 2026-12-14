import {
  ApiError,
  auditQuery,
  brandingBody,
  createApiKeyBody,
  createInviteBody,
  createOrganizationBody,
  createProjectBody,
  transferBody,
  updateOrganizationBody,
} from "@overmark/shared";
import { Hono } from "hono";
import { authorize } from "../../permissions/authorize";
import { orgCan } from "../../permissions/capabilities";
import { loadOrganization } from "../../services/access";
import * as apiKeys from "../../services/api-keys";
import * as audit from "../../services/audit";
import * as branding from "../../services/branding";
import { exportOrganization } from "../../services/export";
import * as instance from "../../services/instance";
import * as invites from "../../services/invites";
import * as organizations from "../../services/organizations";
import * as projects from "../../services/projects";
import { parseQuery, pathId, type V1Env, who, write } from "../middleware";
import type { V1Deps } from "./context";

export function organizationRoutes(deps: V1Deps) {
  const { db, config } = deps;
  const app = new Hono<V1Env>();

  /** The organization in the path, loaded through the actor's access (else 401/404). */
  const org = async (w: Awaited<ReturnType<typeof who>>, id: string) =>
    loadOrganization(db, w.actor, id);

  app.get("/organizations", async (c) => {
    const w = await who(c, deps);
    if (w.actor.type === "anonymous") throw new ApiError("unauthenticated", "Sign in first.");
    if (w.actor.type !== "user") {
      throw new ApiError("forbidden", "Only signed-in people have organization memberships.");
    }
    const rows = await organizations.listForUser(db, w.actor.userId);
    return c.json({
      organizations: rows.map(({ id, name, slug, role }) => ({ id, name, slug, role })),
    });
  });

  app.post("/organizations", async (c) => {
    const { w, body } = await write(c, deps, createOrganizationBody);
    const { orgCreation } = await instance.getSettings(db, config);
    const { caller } = await authorize(deps, w, "org.create", { type: "instance", orgCreation });
    if (w.actor.type !== "user") throw new ApiError("forbidden", "Only people own organizations.");
    if (config.cloud) deps.limiter.hit("orgCreateUser", w.actor.userId);
    const organization = await organizations.create(db, caller, body, w.actor.userId, {
      recheck: config,
    });
    return c.json({ organization }, 201);
  });

  app.get("/organizations/:orgId", async (c) => {
    const w = await who(c, deps);
    const o = await org(w, pathId(c, "orgId"));
    const { decision } = await authorize(deps, w, "org.read", o.resource);
    const role = w.actor.type === "user" ? (w.actor.orgRoles[o.id] ?? null) : null;
    return c.json({
      organization: { id: o.id, name: o.name, slug: o.slug, createdAt: o.createdAt.toISOString() },
      role,
      // Dashboard design SA4: how the caller reads it, and what they may do there.
      via: decision.via === "instance" ? "instance" : "organization",
      can: orgCan(w.actor, o.id),
    });
  });

  app.get("/organizations/:orgId/export", async (c) => {
    const w = await who(c, deps);
    const o = await org(w, pathId(c, "orgId"));
    await authorize(deps, w, "org.read", o.resource);
    if (w.actor.type !== "user" || w.actor.orgRoles[o.id] !== "owner")
      throw new ApiError("forbidden", "Only the owner can export this organization.");
    deps.limiter.hit("exportOrg", o.id);
    return exportOrganization(c, db, w.actor, o.id, deps.logger);
  });
  app.patch("/organizations/:orgId", async (c) => {
    const { w, body } = await write(c, deps, updateOrganizationBody);
    const o = await org(w, pathId(c, "orgId"));
    const { caller } = await authorize(deps, w, "org.update", o.resource);
    return c.json({ organization: await organizations.update(db, caller, o.id, body) });
  });

  app.delete("/organizations/:orgId", async (c) => {
    const { w } = await write(c, deps, null);
    const o = await org(w, pathId(c, "orgId"));
    const { caller } = await authorize(deps, w, "org.delete", o.resource);
    await organizations.remove(db, caller, o.id, deps.polar);
    return c.body(null, 204);
  });

  app.post("/organizations/:orgId/transfer", async (c) => {
    const { w, body } = await write(c, deps, transferBody);
    const o = await org(w, pathId(c, "orgId"));
    const { caller } = await authorize(deps, w, "org.transfer", o.resource);
    return c.json(
      await organizations.transferOwnership(db, caller, o.id, body.userId, config.cloud),
    );
  });

  app.get("/organizations/:orgId/members", async (c) => {
    const w = await who(c, deps);
    const o = await org(w, pathId(c, "orgId"));
    await authorize(deps, w, "org.member.read", o.resource);
    return c.json({ members: await organizations.listMembers(db, o.id) });
  });

  // Every organization member is an admin or the owner, so leaving needs exactly what removing
  // someone else needs; the service refuses the owner either way.
  app.delete("/organizations/:orgId/members/:userId", async (c) => {
    const { w } = await write(c, deps, null);
    const o = await org(w, pathId(c, "orgId"));
    const { caller } = await authorize(deps, w, "org.member.manage", o.resource);
    const removed = await organizations.removeMember(deps, caller, o.id, pathId(c, "userId"));
    return c.json({ removed });
  });

  const orgTarget = (o: { id: string; name: string }): invites.InviteTarget => ({
    scope: "organization",
    organizationId: o.id,
    organizationName: o.name,
  });

  app.get("/organizations/:orgId/invites", async (c) => {
    const w = await who(c, deps);
    const o = await org(w, pathId(c, "orgId"));
    await authorize(deps, w, "org.member.manage", o.resource);
    return c.json({ invites: await invites.list(db, orgTarget(o)) });
  });

  app.post("/organizations/:orgId/invites", async (c) => {
    const { w, body } = await write(c, deps, createInviteBody);
    const o = await org(w, pathId(c, "orgId"));
    const { caller, decision } = await authorize(deps, w, "org.member.manage", o.resource);
    deps.limiter.hit("inviteCreate", `${caller.type}:${caller.id}`);
    return c.json(await invites.create(deps, caller, decision, orgTarget(o), body), 201);
  });

  app.delete("/organizations/:orgId/invites/:inviteId", async (c) => {
    const { w } = await write(c, deps, null);
    const o = await org(w, pathId(c, "orgId"));
    const { caller } = await authorize(deps, w, "org.member.manage", o.resource);
    await invites.revoke(db, caller, orgTarget(o), pathId(c, "inviteId"));
    return c.body(null, 204);
  });

  app.get("/organizations/:orgId/api-keys", async (c) => {
    const w = await who(c, deps);
    const o = await org(w, pathId(c, "orgId"));
    await authorize(deps, w, "org.apikey.manage", o.resource);
    return c.json({ apiKeys: await apiKeys.list(db, o.id) });
  });

  app.post("/organizations/:orgId/api-keys", async (c) => {
    const { w, body } = await write(c, deps, createApiKeyBody);
    const o = await org(w, pathId(c, "orgId"));
    const { caller } = await authorize(deps, w, "org.apikey.manage", o.resource);
    return c.json(await apiKeys.create(deps, caller, o.id, body), 201);
  });

  app.delete("/organizations/:orgId/api-keys/:keyId", async (c) => {
    const { w } = await write(c, deps, null);
    const o = await org(w, pathId(c, "orgId"));
    const { caller } = await authorize(deps, w, "org.apikey.manage", o.resource);
    await apiKeys.remove(db, caller, o.id, pathId(c, "keyId"));
    return c.body(null, 204);
  });

  app.get("/organizations/:orgId/branding", async (c) => {
    const w = await who(c, deps);
    const o = await org(w, pathId(c, "orgId"));
    await authorize(deps, w, "org.branding", o.resource);
    return c.json(await branding.get(db, { organizationId: o.id }, config.publicUrl));
  });

  app.put("/organizations/:orgId/branding", async (c) => {
    const { w, body } = await write(c, deps, brandingBody);
    const o = await org(w, pathId(c, "orgId"));
    const { caller } = await authorize(deps, w, "org.branding", o.resource);
    return c.json(await branding.put(db, caller, { organizationId: o.id }, body, config.publicUrl));
  });

  app.get("/organizations/:orgId/audit", async (c) => {
    const w = await who(c, deps);
    const o = await org(w, pathId(c, "orgId"));
    await authorize(deps, w, "org.audit.read", o.resource);
    const q = parseQuery(c, auditQuery);
    return c.json(await audit.list(db, { organizationId: o.id }, q));
  });

  app.post("/organizations/:orgId/projects", async (c) => {
    const { w, body } = await write(c, deps, createProjectBody);
    const o = await org(w, pathId(c, "orgId"));
    const { caller } = await authorize(deps, w, "project.create", o.resource);
    return c.json({ project: await projects.create(deps, caller, o.id, body) }, 201);
  });

  return app;
}
