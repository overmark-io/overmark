import {
  ApiError,
  brandingBody,
  can,
  canGrant,
  createInviteBody,
  effectiveProjectRole,
  idSchema,
  projectMembersQuery,
  resolveReporterVisibility,
  updateProjectBody,
  updateProjectMemberBody,
} from "@overmark/shared";
import { Hono } from "hono";
import { z } from "zod";
import { authorize } from "../../permissions/authorize";
import { projectCan } from "../../permissions/capabilities";
import {
  listAccessibleProjects,
  loadOrganization,
  loadProject,
  projectResource,
} from "../../services/access";
import * as branding from "../../services/branding";
import * as installs from "../../services/installs";
import * as invites from "../../services/invites";
import * as projectMembers from "../../services/project-members";
import * as projects from "../../services/projects";
import { parseQuery, pathId, type V1Env, type Who, who, write } from "../middleware";
import { authorizeVisible, type V1Deps } from "./context";

const listQuery = z.object({ organizationId: idSchema.optional() });

export function projectRoutes(deps: V1Deps) {
  const { db } = deps;
  const app = new Hono<V1Env>();

  /** The project in the path, loaded through the actor's access (else 401/404). */
  const load = (w: Who, id: string) => loadProject(db, w.actor, id);

  app.get("/projects", async (c) => {
    const w = await who(c, deps);
    if (w.actor.type === "anonymous") throw new ApiError("unauthenticated", "Sign in first.");
    const { organizationId } = parseQuery(c, listQuery);
    // Without an organization the instance admin lists only their own projects, like anyone
    // else; naming a foreign organization lists all of its projects and is logged.
    const actor =
      w.actor.type === "user" && w.actor.isInstanceAdmin && organizationId === undefined
        ? { ...w.actor, isInstanceAdmin: false }
        : w.actor;
    // Review N12: naming an organization is itself a read of it. For the instance admin outside
    // their own organizations that is noted even when it has no projects.
    if (organizationId !== undefined && w.actor.type === "user" && w.actor.isInstanceAdmin) {
      const decision = can(w.actor, "org.read", { type: "organization", organizationId });
      if (decision.allowed && decision.via === "instance") {
        // Loaded through access first, so an id that names nothing stays a plain empty list.
        const o = await loadOrganization(db, w.actor, organizationId).catch(() => null);
        if (o) await authorize(deps, w, "org.read", o.resource);
      }
    }
    const rows = await listAccessibleProjects(db, actor, organizationId);
    const visible = [];
    for (const row of rows) {
      // Defence in depth: the query is scoped already; each row must also pass `can`.
      const resource = projectResource(row);
      const decision = can(actor, "project.read", resource);
      if (decision.allowed) {
        // Dashboard design SA4: the role that passed and what the caller may do there.
        visible.push({
          ...projects.toProject(row),
          role: decision.role,
          // The caller's real actor: the instance admin keeps their capabilities in "mine".
          can: projectCan(w.actor, resource),
        });
      }
    }
    return c.json({ projects: visible });
  });

  app.get("/projects/:projectId", async (c) => {
    const w = await who(c, deps);
    const p = await load(w, pathId(c, "projectId"));
    const { decision } = await authorize(deps, w, "project.read", p.resource);
    return c.json({
      project: projects.toProject(p.row),
      role: decision.role,
      via: decision.via,
      can: projectCan(w.actor, p.resource),
    });
  });

  app.patch("/projects/:projectId", async (c) => {
    const { w, body } = await write(c, deps, updateProjectBody);
    const p = await load(w, pathId(c, "projectId"));
    const { caller } = await authorize(deps, w, "project.settings", p.resource);
    const project = await projects.update(db, caller, target(p), body);
    // As saved: the settings may have changed the reporter visibility.
    const resource = {
      ...p.resource,
      reporterVisibility: resolveReporterVisibility(project.settings),
    };
    return c.json({ project, can: projectCan(w.actor, resource) });
  });

  app.delete("/projects/:projectId", async (c) => {
    const { w } = await write(c, deps, null);
    const p = await load(w, pathId(c, "projectId"));
    const { caller } = await authorize(deps, w, "project.delete", p.resource);
    await projects.remove(db, caller, target(p));
    return c.body(null, 204);
  });

  app.get("/projects/:projectId/branding", async (c) => {
    const w = await who(c, deps);
    const p = await load(w, pathId(c, "projectId"));
    await authorizeVisible(deps, w, "org.branding", orgResource(p));
    return c.json(await branding.get(db, target(p), deps.config.publicUrl));
  });

  app.put("/projects/:projectId/branding", async (c) => {
    const { w, body } = await write(c, deps, brandingBody);
    const p = await load(w, pathId(c, "projectId"));
    const { caller } = await authorizeVisible(deps, w, "org.branding", orgResource(p));
    return c.json(await branding.put(db, caller, target(p), body, deps.config.publicUrl));
  });

  app.get("/projects/:projectId/members", async (c) => {
    const w = await who(c, deps);
    const p = await load(w, pathId(c, "projectId"));
    const { decision } = await authorize(deps, w, "project.share", p.resource);
    const q = parseQuery(c, projectMembersQuery);
    const { members, guests, guestsNextCursor } = await projectMembers.list(db, p.row.id, {
      cursor: q.guestCursor ?? null,
      limit: q.guestLimit,
    });
    // Dashboard design SA5: the rows the caller may change, by the rule `updateRole` and
    // `remove` enforce (never their own row).
    const self = w.actor.type === "user" ? w.actor.userId : null;
    return c.json({
      members: members.map((m) => ({
        ...m,
        manageable: m.userId !== self && canGrant(decision, effectiveProjectRole(m.role)),
      })),
      guests,
      guestsNextCursor,
    });
  });

  // Dashboard design SA7: the allowed origins the widget was seen on.
  app.get("/projects/:projectId/installs", async (c) => {
    const w = await who(c, deps);
    const p = await load(w, pathId(c, "projectId"));
    await authorize(deps, w, "project.settings", p.resource);
    return c.json({ installs: await installs.list(db, p.row) });
  });

  app.patch("/projects/:projectId/members/:userId", async (c) => {
    const {
      w,
      body: { role },
    } = await write(c, deps, updateProjectMemberBody);
    const p = await load(w, pathId(c, "projectId"));
    const { caller, decision } = await authorize(deps, w, "project.share", p.resource);
    const result = await projectMembers.updateRole(
      db,
      caller,
      decision,
      target(p),
      pathId(c, "userId"),
      role,
    );
    return c.json(result);
  });

  app.delete("/projects/:projectId/members/:userId", async (c) => {
    const { w } = await write(c, deps, null);
    const p = await load(w, pathId(c, "projectId"));
    const userId = pathId(c, "userId");
    if (w.actor.type === "user" && w.actor.userId === userId) {
      // Leaving: anyone who can see the project may drop their own project role (the service
      // answers 404 when they hold none).
      const { caller } = await authorize(deps, w, "project.read", p.resource);
      const removed = await projectMembers.remove(
        deps,
        { ...caller, via: "project" },
        null,
        target(p),
        userId,
      );
      return c.json({ removed });
    }
    const { caller, decision } = await authorize(deps, w, "project.share", p.resource);
    const removed = await projectMembers.remove(deps, caller, decision, target(p), userId);
    return c.json({ removed });
  });

  app.delete("/projects/:projectId/guests/:guestId", async (c) => {
    const { w } = await write(c, deps, null);
    const p = await load(w, pathId(c, "projectId"));
    const { caller } = await authorize(deps, w, "project.share", p.resource);
    await projectMembers.revokeGuest(deps, caller, target(p), pathId(c, "guestId"));
    return c.body(null, 204);
  });

  const inviteTarget = (p: Awaited<ReturnType<typeof load>>): invites.InviteTarget => ({
    scope: "project",
    organizationId: p.row.organizationId,
    organizationName: p.organizationName,
    projectId: p.row.id,
    projectName: p.row.name,
  });

  app.get("/projects/:projectId/invites", async (c) => {
    const w = await who(c, deps);
    const p = await load(w, pathId(c, "projectId"));
    await authorize(deps, w, "project.share", p.resource);
    return c.json({ invites: await invites.list(db, inviteTarget(p)) });
  });

  app.post("/projects/:projectId/invites", async (c) => {
    const { w, body } = await write(c, deps, createInviteBody);
    const p = await load(w, pathId(c, "projectId"));
    const { caller, decision } = await authorize(deps, w, "project.share", p.resource);
    deps.limiter.hit("inviteCreate", `${caller.type}:${caller.id}`);
    return c.json(await invites.create(deps, caller, decision, inviteTarget(p), body), 201);
  });

  app.delete("/projects/:projectId/invites/:inviteId", async (c) => {
    const { w } = await write(c, deps, null);
    const p = await load(w, pathId(c, "projectId"));
    const { caller } = await authorize(deps, w, "project.share", p.resource);
    await invites.revoke(db, caller, inviteTarget(p), pathId(c, "inviteId"));
    return c.body(null, 204);
  });

  return app;
}

const target = (p: { row: { id: string; organizationId: string } }) => ({
  organizationId: p.row.organizationId,
  projectId: p.row.id,
});

const orgResource = (p: { row: { organizationId: string } }) => ({
  type: "organization" as const,
  organizationId: p.row.organizationId,
});
