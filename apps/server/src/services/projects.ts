import { randomBytes } from "node:crypto";
import { type Db, newId, schema } from "@overmark/db";
import {
  ApiError,
  mergeProjectSettings,
  type ProjectSettingsPatch,
  parseProjectSettings,
} from "@overmark/shared";
import type { Project } from "@overmark/shared/types";
import { and, count, eq, sql } from "drizzle-orm";
import { recheck } from "../permissions/recheck";
import type { Plans } from "../plans";
import { type ProjectRow, projectResource } from "./access";
import { type Caller, record } from "./audit";

// Projects (design §7). Callers have loaded the project through the actor's access and
// authorised the action; every statement here still filters on the ids it was given.

const { project } = schema;

export type { Project };

export function toProject(row: ProjectRow): Project {
  return {
    id: row.id,
    organizationId: row.organizationId,
    name: row.name,
    publicKey: row.publicKey,
    allowedDomains: row.allowedDomains,
    settings: parseProjectSettings(row.settings),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** `pk_` + 144 random bits. Identifies the project to the widget; not a secret. */
export function generatePublicKey(): string {
  return `pk_${randomBytes(18).toString("base64url")}`;
}

function settingsOrThrow(stored: unknown, patch: ProjectSettingsPatch | undefined) {
  const merged = mergeProjectSettings(stored, patch ?? {});
  if (!merged.success) {
    throw new ApiError("validation", "Invalid project settings.", {
      issues: merged.error.issues,
    });
  }
  return merged.data;
}

export interface CreateProjectInput {
  name: string;
  allowedDomains?: string[];
  settings?: ProjectSettingsPatch;
}

export async function create(
  deps: { db: Db; plans: Plans },
  by: Caller,
  organizationId: string,
  input: CreateProjectInput,
): Promise<Project> {
  const settings = settingsOrThrow({}, input.settings);
  return deps.db.transaction(async (tx) => {
    // Serialises creates in one organization, so the plan-limit count cannot be raced.
    await tx.execute(sql`select 1 from "organization" where id = ${organizationId} for update`);
    await recheck(tx, by, "project.create", { type: "organization", organizationId });
    const [existing] = await tx
      .select({ n: count() })
      .from(project)
      .where(eq(project.organizationId, organizationId));
    await deps.plans.assertWithin(tx, organizationId, "projects", existing?.n ?? 0);
    const [row] = await tx
      .insert(project)
      .values({
        id: newId(),
        organizationId,
        name: input.name,
        publicKey: generatePublicKey(),
        allowedDomains: input.allowedDomains ?? [],
        // Store only what was set, so later default changes reach untouched fields.
        settings: input.settings ?? {},
        createdBy: by.type === "user" ? by.id : null,
      })
      .returning();
    if (!row) throw new Error("project insert returned nothing");
    await record(tx, by, {
      action: "project.create",
      organizationId,
      projectId: row.id,
      targetType: "project",
      targetId: row.id,
      meta: { name: row.name, allowedDomains: row.allowedDomains },
    });
    return { ...toProject(row), settings };
  });
}

export interface UpdateProjectInput {
  name?: string;
  allowedDomains?: string[];
  settings?: ProjectSettingsPatch;
}

/** Name, domains and a deep-merged settings patch; audited as `project.settings`. */
export async function update(
  db: Db,
  by: Caller,
  target: { organizationId: string; projectId: string },
  patch: UpdateProjectInput,
): Promise<Project> {
  return db.transaction(async (tx) => {
    const [before] = await tx
      .select()
      .from(project)
      .where(
        and(eq(project.id, target.projectId), eq(project.organizationId, target.organizationId)),
      )
      .for("update");
    if (!before) throw new ApiError("not_found", "No such project.");
    // Domains and visibility decide who sees what: re-check the caller's right (review N2).
    await recheck(tx, by, "project.settings", projectResource(before));
    const set: Partial<typeof project.$inferInsert> = {};
    const changed: Record<string, { from: unknown; to: unknown }> = {};
    if (patch.name !== undefined && patch.name !== before.name) {
      set.name = patch.name;
      changed.name = { from: before.name, to: patch.name };
    }
    if (
      patch.allowedDomains !== undefined &&
      JSON.stringify(patch.allowedDomains) !== JSON.stringify(before.allowedDomains)
    ) {
      set.allowedDomains = patch.allowedDomains;
      changed.allowedDomains = { from: before.allowedDomains, to: patch.allowedDomains };
    }
    if (patch.settings !== undefined) {
      const from = parseProjectSettings(before.settings);
      const to = settingsOrThrow(before.settings, patch.settings);
      if (JSON.stringify(from) !== JSON.stringify(to)) {
        set.settings = to;
        changed.settings = { from, to };
      }
    }
    if (Object.keys(set).length === 0) return toProject(before);
    const [after] = await tx
      .update(project)
      .set({ ...set, updatedAt: new Date() })
      .where(eq(project.id, before.id))
      .returning();
    if (!after) throw new ApiError("not_found", "No such project.");
    await record(tx, by, {
      action: "project.settings",
      organizationId: before.organizationId,
      projectId: before.id,
      targetType: "project",
      targetId: before.id,
      meta: { changed },
    });
    return toProject(after);
  });
}

/** Deletes the project; members, invites, guests, branding and queued emails cascade. */
export async function remove(
  db: Db,
  by: Caller,
  target: { organizationId: string; projectId: string },
): Promise<void> {
  await db.transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(project)
      .where(
        and(eq(project.id, target.projectId), eq(project.organizationId, target.organizationId)),
      )
      .for("update");
    if (!row) throw new ApiError("not_found", "No such project.");
    // Review V1: the caller's right as it is now, not as the route saw it.
    await recheck(tx, by, "project.delete", projectResource(row));
    await tx.delete(project).where(eq(project.id, row.id));
    await record(tx, by, {
      action: "project.delete",
      organizationId: target.organizationId,
      projectId: row.id,
      targetType: "project",
      targetId: row.id,
      meta: { name: row.name },
    });
  });
}
