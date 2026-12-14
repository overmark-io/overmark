import { type DbOrTx, schema } from "@overmark/db";
import { ApiError, can, type ProjectRole } from "@overmark/shared";
import type { MeResponse } from "@overmark/shared/types";
import { and, asc, eq, sql } from "drizzle-orm";
import { Hono } from "hono";
import { resolveActor } from "../auth/actor";
import type { Auth } from "../auth/auth";
import type { Config } from "../config";
import { orgCan } from "../permissions/capabilities";
import * as instance from "../services/instance";
import { listForUser } from "../services/organizations";
import type { V1Env } from "./middleware";

// GET /api/v1/me (design §8.2): who is asking and what they belong to, for users, API keys
// and guests, with the capability booleans the dashboard shows its controls from (dashboard
// design SA1).

export type { MeResponse };

const { account, organization, project, projectMember } = schema;

export function meRoutes(deps: { auth: Auth; db: DbOrTx; config: Config }) {
  const app = new Hono<V1Env>();
  app.get("/me", async (c) => {
    const resolved = c.get("resolved") ?? (await resolveActor(deps, c.req.raw.headers));
    const { actor, user } = resolved;
    c.header("Cache-Control", "no-store");
    if (actor.type === "anonymous") {
      throw new ApiError("unauthenticated", "Sign in or send an API key.");
    }
    const body: MeResponse = {
      actor,
      user: null,
      isInstanceAdmin: actor.type === "user" && actor.isInstanceAdmin,
      can: { createOrganization: false },
      organizations: [],
      projects: [],
    };
    if (actor.type === "user") {
      const [orgs, projects, credential, settings] = await Promise.all([
        listForUser(deps.db, actor.userId),
        deps.db
          .select({
            id: project.id,
            organizationId: project.organizationId,
            organizationName: organization.name,
            name: project.name,
            role: projectMember.role,
          })
          .from(projectMember)
          .innerJoin(project, eq(project.id, projectMember.projectId))
          .innerJoin(organization, eq(organization.id, project.organizationId))
          .where(eq(projectMember.userId, actor.userId))
          .orderBy(asc(project.name), asc(project.id)),
        deps.db
          .select({ id: account.id })
          .from(account)
          .where(and(eq(account.userId, actor.userId), eq(account.providerId, "credential")))
          .limit(1),
        instance.getSettings(deps.db, deps.config),
      ]);
      body.user = user ? { ...user, hasPassword: credential.length > 0 } : null;
      if (body.user && deps.config.cloud) {
        const [factor] = await deps.db
          .select({ enabled: schema.user.twoFactorEnabled })
          .from(schema.user)
          .where(eq(schema.user.id, actor.userId));
        body.user.twoFactorEnabled = !!factor?.enabled;
      }
      body.can.createOrganization = can(actor, "org.create", {
        type: "instance",
        orgCreation: settings.orgCreation,
      }).allowed;
      body.organizations = orgs.map(({ id, name, slug, role }) => ({
        id,
        name,
        slug,
        role,
        can: orgCan(actor, id),
      }));
      body.projects = projects.map((p) => ({ ...p, role: p.role as ProjectRole }));
    } else if (actor.type === "api_key") {
      const [org] = await deps.db
        .select({ id: organization.id, name: organization.name, slug: organization.slug })
        .from(organization)
        .where(eq(organization.id, actor.organizationId));
      if (org) body.organizations = [{ ...org, role: null, can: null }];
    } else if (actor.type === "guest") {
      // A guest's one project, at reporter level; it is a member of no organization.
      body.projects = await deps.db
        .select({
          id: project.id,
          organizationId: project.organizationId,
          organizationName: organization.name,
          name: project.name,
          role: sql<ProjectRole>`'reporter'`,
        })
        .from(project)
        .innerJoin(organization, eq(organization.id, project.organizationId))
        .where(eq(project.id, actor.projectId));
    }
    return c.json(body);
  });
  return app;
}
