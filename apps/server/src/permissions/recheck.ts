import { type DbOrTx, schema } from "@overmark/db";
import {
  type Action,
  type Actor,
  ApiError,
  can,
  isOrgRole,
  isProjectRole,
  type OrgRole,
  type ProjectRole,
  type Resource,
} from "@overmark/shared";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { publicGuestAdmitted } from "../auth/actor";
import { assertWritable } from "../plans";
import { parseApiKeyMetadata } from "../services/api-keys";
import type { Caller } from "../services/audit";
import type { Allowed } from "./authorize";

// Review N2: the route authorizes from roles read when the request arrived. A service that
// grants or changes access calls `recheck` inside its own transaction: it locks the caller's
// membership rows (and those of the people the change is about, in one fixed order), reads the
// roles again and asks `can()` once more. A removal or demotion that committed in between is
// therefore seen, and one that starts later waits for this transaction and then sees (and
// revokes) what it created.
//
// Lock order, everywhere: `member` rows by id, then `project_member` rows by user id, then the
// instance admin row (shared). Removal and demotion take their rows through `recheck` too, so
// two of these never wait on each other in a cycle. The instance transfer updates the admin
// row first and then only touches invites.

const { apikey, instanceSetting, member, project, projectGuest, projectMember } = schema;

const REFUSED = {
  unauthenticated: () => new ApiError("unauthenticated", "Sign in or send an API key."),
  forbidden: () => new ApiError("forbidden", "You do not have permission to do this."),
  read_only: () => new ApiError("read_only", "This API key is read-only."),
  not_found: () => new ApiError("not_found", "Not found."),
} as const;

export interface RecheckOptions {
  /** Read/delete variants of mixed permissions remain available in read-only mode. */
  operation?: "read" | "delete";
  /**
   * Other people whose membership rows the change is about (the member being removed, the
   * person whose role changes). Their rows are locked together with the caller's, `FOR UPDATE`,
   * in the fixed order; the service may then read them again without a new lock wait. Without
   * others the caller's rows are locked `FOR SHARE`.
   */
  others?: string[];
  /**
   * Lock `others` (and the caller) `FOR SHARE` instead of `FOR UPDATE`: for a change that only
   * needs them to stay as they are (assigning a thread to someone), not to change them.
   */
  shareOthers?: boolean;
}

/**
 * Locks the caller's current roles inside `tx`, re-runs the permission check for `action` on
 * `resource` and returns the fresh decision (use it for `canGrant`). Throws 401/403/404 like
 * `authorize` when the caller has lost the right in the meantime.
 */
export async function recheck(
  tx: DbOrTx,
  caller: Caller,
  action: Action,
  resource: Resource,
  options: RecheckOptions = {},
): Promise<Allowed> {
  const actor = await lockActor(tx, caller, resource, options);
  const decision = can(actor, action, resource);
  if (!decision.allowed) throw REFUSED[decision.reason]();
  if (caller.billing && resource.type !== "instance" && !options.operation)
    await assertWritable(tx, resource.organizationId, action, caller.billing);
  return decision;
}

/**
 * The locking half of `recheck`: locks the caller's current roles inside `tx` (same rows, same
 * order) and returns the fresh actor, for a caller that needs several `can()` answers on one
 * resource (comment threads: read, read-all, then the action). Refusals are the caller's to
 * raise with `refusal`.
 */
export async function recheckActor(
  tx: DbOrTx,
  caller: Caller,
  resource: Resource,
  options: RecheckOptions = {},
): Promise<Actor> {
  return lockActor(tx, caller, resource, options);
}

/** The error `recheck` throws for a refused decision. */
export function refusal(reason: keyof typeof REFUSED): ApiError {
  return REFUSED[reason]();
}

async function lockActor(
  tx: DbOrTx,
  caller: Caller,
  resource: Resource,
  options: RecheckOptions,
): Promise<Actor> {
  switch (caller.type) {
    case "user":
      return lockUser(tx, caller.id as string, resource, options);
    case "api_key": {
      const [key] = await tx
        .select({ id: apikey.id, referenceId: apikey.referenceId, metadata: apikey.metadata })
        .from(apikey)
        .where(eq(apikey.id, caller.id as string))
        .for("share");
      if (!key) throw new ApiError("invalid_api_key", "Invalid, expired or deleted API key.");
      const meta = parseApiKeyMetadata(key.metadata);
      return {
        type: "api_key",
        keyId: key.id,
        organizationId: key.referenceId,
        projectIds: meta.projectIds,
        readOnly: meta.readOnly,
      };
    }
    case "guest": {
      // Comments design §2.4: a public guest only while the project lets anyone comment. The
      // project row is read as the caller's transaction sees it; comment writes have already
      // locked it (`FOR SHARE`), and settings changes take it `FOR UPDATE`.
      const [guest] = await tx
        .select({
          id: projectGuest.id,
          projectId: projectGuest.projectId,
          selfRegistered: projectGuest.selfRegistered,
          settings: project.settings,
        })
        .from(projectGuest)
        .innerJoin(project, eq(project.id, projectGuest.projectId))
        .where(and(eq(projectGuest.id, caller.id as string), isNull(projectGuest.revokedAt)))
        .for("share", { of: projectGuest });
      if (
        !guest ||
        resource.type === "instance" ||
        !publicGuestAdmitted(guest.selfRegistered, guest.settings)
      ) {
        throw new ApiError("unauthenticated", "Invalid or revoked guest token.");
      }
      return {
        type: "guest",
        guestId: guest.id,
        projectId: guest.projectId,
        organizationId: resource.organizationId,
        userId: null,
        ...(guest.selfRegistered ? { selfRegistered: true as const } : {}),
      };
    }
    case "system":
      throw new Error("recheck: the system caller is not authorized through can()");
  }
}

async function lockUser(
  tx: DbOrTx,
  userId: string,
  resource: Resource,
  { others, shareOthers }: RecheckOptions,
): Promise<Actor> {
  const ids = [...new Set([userId, ...(others ?? [])])];
  // Only the caller: a shared lock, so one person's parallel requests do not queue behind each
  // other; removal and demotion take the rows for update and wait. With others (even when the
  // other is the caller, as in leaving): for update, so the lock is never upgraded later.
  const strength = others !== undefined && others.length > 0 && !shareOthers ? "update" : "share";
  const orgRoles: Record<string, OrgRole> = {};
  const projectRoles: Record<string, ProjectRole> = {};
  if (resource.type !== "instance") {
    const orgRows = await tx
      .select({ userId: member.userId, role: member.role })
      .from(member)
      .where(and(eq(member.organizationId, resource.organizationId), inArray(member.userId, ids)))
      .orderBy(member.id)
      .for(strength);
    const own = orgRows.find((row) => row.userId === userId);
    if (own && isOrgRole(own.role)) orgRoles[resource.organizationId] = own.role;
    if (resource.type === "project" || resource.type === "comment") {
      const projectRows = await tx
        .select({ userId: projectMember.userId, role: projectMember.role })
        .from(projectMember)
        .where(
          and(eq(projectMember.projectId, resource.projectId), inArray(projectMember.userId, ids)),
        )
        .orderBy(projectMember.userId)
        .for(strength);
      const ownProject = projectRows.find((row) => row.userId === userId);
      if (ownProject && isProjectRole(ownProject.role)) {
        projectRoles[resource.projectId] = ownProject.role;
      }
    }
  }
  // The transfer updates this row, so holding it shared means the role cannot move until the
  // change commits.
  const [admin] = await tx.execute<{ user_id: string | null }>(
    sql`select ${instanceSetting.value}->>'userId' as user_id from ${instanceSetting} where ${instanceSetting.key} = 'instance_admin' for share`,
  );
  return {
    type: "user",
    userId,
    isInstanceAdmin: admin?.user_id === userId,
    orgRoles,
    projectRoles,
  };
}
