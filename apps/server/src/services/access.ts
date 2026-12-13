import { type DbOrTx, schema } from "@overmark/db";
import {
  type Actor,
  ApiError,
  parseProjectSettings,
  type Resource,
  resolveReporterVisibility,
} from "@overmark/shared";
import { and, asc, eq, inArray, type SQL, sql } from "drizzle-orm";

// Loading organizations and projects *through the actor's access*. Every route reads the row it
// acts on with one of these, so a row outside the actor's reach is never loaded at all (404),
// whatever `can()` would later say. `can()` then decides the action at the actor's role.

const { organization, project } = schema;

const NOTHING = sql`false`;

/** SQL condition on `organization.id`: the organizations the actor can see anything of. */
export function organizationAccess(actor: Actor): SQL {
  switch (actor.type) {
    case "anonymous":
    case "guest":
      return NOTHING;
    case "api_key":
      return eq(organization.id, actor.organizationId);
    case "user": {
      if (actor.isInstanceAdmin) return sql`true`;
      const ids = Object.keys(actor.orgRoles);
      return ids.length > 0 ? inArray(organization.id, ids) : NOTHING;
    }
  }
}

/** SQL condition on `project`: the projects the actor holds any role on. */
export function projectAccess(actor: Actor): SQL {
  switch (actor.type) {
    case "anonymous":
      return NOTHING;
    case "guest":
      return and(
        eq(project.id, actor.projectId),
        eq(project.organizationId, actor.organizationId),
      ) as SQL;
    case "api_key":
      return and(
        eq(project.organizationId, actor.organizationId),
        actor.projectIds === null ? undefined : inArray(project.id, actor.projectIds),
      ) as SQL;
    case "user": {
      if (actor.isInstanceAdmin) return sql`true`;
      const orgIds = Object.keys(actor.orgRoles);
      const projectIds = Object.keys(actor.projectRoles);
      const parts: SQL[] = [];
      if (orgIds.length > 0) parts.push(inArray(project.organizationId, orgIds));
      if (projectIds.length > 0) parts.push(inArray(project.id, projectIds));
      if (parts.length === 0) return NOTHING;
      return sql`(${sql.join(parts, sql` or `)})`;
    }
  }
}

export interface LoadedOrganization {
  id: string;
  name: string;
  slug: string;
  createdAt: Date;
  resource: Resource & { type: "organization" };
}

export type ProjectRow = typeof project.$inferSelect;

export interface LoadedProject {
  row: ProjectRow;
  organizationName: string;
  resource: Resource & { type: "project" };
}

function requireActor(actor: Actor): void {
  if (actor.type === "anonymous") {
    throw new ApiError("unauthenticated", "Sign in or send an API key.");
  }
}

/** The organization, if the actor can reach it; else 401 (anonymous) or 404. */
export async function loadOrganization(
  db: DbOrTx,
  actor: Actor,
  organizationId: string,
): Promise<LoadedOrganization> {
  requireActor(actor);
  const [row] = await db
    .select({
      id: organization.id,
      name: organization.name,
      slug: organization.slug,
      createdAt: organization.createdAt,
    })
    .from(organization)
    .where(and(eq(organization.id, organizationId), organizationAccess(actor)));
  if (!row) throw new ApiError("not_found", "No such organization.");
  return { ...row, resource: { type: "organization", organizationId: row.id } };
}

export function projectResource(row: ProjectRow): Resource & { type: "project" } {
  return {
    type: "project",
    organizationId: row.organizationId,
    projectId: row.id,
    reporterVisibility: resolveReporterVisibility(parseProjectSettings(row.settings)),
  };
}

/**
 * The project, if the actor holds any role on it (or on its organization); else 401 or 404.
 * Organization admins reach a project through `projectAccess` as well.
 */
export async function loadProject(
  db: DbOrTx,
  actor: Actor,
  projectId: string,
): Promise<LoadedProject> {
  requireActor(actor);
  const [found] = await db
    .select({ row: project, organizationName: organization.name })
    .from(project)
    .innerJoin(organization, eq(organization.id, project.organizationId))
    .where(and(eq(project.id, projectId), projectAccess(actor)));
  if (!found) throw new ApiError("not_found", "No such project.");
  return { ...found, resource: projectResource(found.row) };
}

/** The projects the actor can reach, optionally within one organization, by name. */
export async function listAccessibleProjects(
  db: DbOrTx,
  actor: Actor,
  organizationId?: string,
): Promise<ProjectRow[]> {
  requireActor(actor);
  return db
    .select()
    .from(project)
    .where(
      and(
        projectAccess(actor),
        organizationId === undefined ? undefined : eq(project.organizationId, organizationId),
      ),
    )
    .orderBy(asc(project.name), asc(project.id));
}
