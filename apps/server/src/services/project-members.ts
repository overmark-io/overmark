import { type Db, type DbOrTx, schema } from "@overmark/db";
import {
  ApiError,
  canGrant,
  type Decision,
  effectiveProjectRole,
  isProjectRole,
  type ProjectRole,
  rank,
} from "@overmark/shared";
import type { ProjectGuestSummary, ProjectMember } from "@overmark/shared/types";
import { and, asc, desc, eq, isNull, type SQL } from "drizzle-orm";
import type { Events } from "../events";
import { recheck } from "../permissions/recheck";
import { projectResource } from "./access";
import { type Caller, record } from "./audit";
import { lockAssignedThreads, releasePerson } from "./comments/release";
import { afterCursor, encodeCursor, exactTimestamp } from "./cursor";
import {
  countJoinedThroughInvites,
  type JoinedThroughInvites,
  revokeInvitesCreatedBy,
} from "./organizations";

// People with a role on one project, and its name-only guests (design §3.3, §3.5, §7.3).
// Access that comes from the organization is not here and is changed at the organization.

const { member, project, projectMember, projectGuest, user } = schema;

export type { ProjectGuestSummary, ProjectMember };

type Target = { organizationId: string; projectId: string };

/** Guests per page when the caller names no limit. */
export const GUEST_PAGE = 50;

/**
 * Every member, and one page of unrevoked guests, newest `last_seen_at` first (review M4: a
 * project anyone may comment on has an unbounded number of guests). `last_seen_at` moves when a
 * guest comes back, so a guest seen between two pages can show up twice or be skipped once;
 * callers merge by id.
 */
export async function list(
  db: DbOrTx,
  projectId: string,
  page: { cursor?: string | null; limit?: number } = {},
): Promise<{
  members: ProjectMember[];
  guests: ProjectGuestSummary[];
  guestsNextCursor: string | null;
}> {
  const limit = Math.min(Math.max(page.limit ?? GUEST_PAGE, 1), 100);
  const guestWhere: SQL[] = [eq(projectGuest.projectId, projectId), isNull(projectGuest.revokedAt)];
  if (page.cursor)
    guestWhere.push(afterCursor(projectGuest.lastSeenAt, projectGuest.id, page.cursor));
  const [members, guestRows] = await Promise.all([
    db
      .select({
        userId: projectMember.userId,
        name: user.name,
        email: user.email,
        role: projectMember.role,
        createdAt: projectMember.createdAt,
      })
      .from(projectMember)
      .innerJoin(user, eq(user.id, projectMember.userId))
      .where(eq(projectMember.projectId, projectId))
      .orderBy(asc(projectMember.createdAt), asc(projectMember.userId)),
    db
      .select({
        id: projectGuest.id,
        name: projectGuest.name,
        createdAt: projectGuest.createdAt,
        lastSeenAt: projectGuest.lastSeenAt,
        lastSeenAtExact: exactTimestamp(projectGuest.lastSeenAt),
      })
      .from(projectGuest)
      .where(and(...guestWhere))
      .orderBy(desc(projectGuest.lastSeenAt), desc(projectGuest.id))
      .limit(limit + 1),
  ]);
  const guests = guestRows.slice(0, limit);
  const last = guests[guests.length - 1];
  return {
    members: members.map((m) => ({
      ...m,
      role: asProjectRole(m.role),
      createdAt: m.createdAt.toISOString(),
    })),
    guests: guests.map(({ lastSeenAtExact: _, ...g }) => ({
      ...g,
      createdAt: g.createdAt.toISOString(),
      lastSeenAt: g.lastSeenAt.toISOString(),
    })),
    guestsNextCursor:
      guestRows.length > limit && last
        ? encodeCursor({ at: last.lastSeenAtExact, id: last.id })
        : null,
  };
}

/**
 * Inside the caller's transaction: locks the caller's and the target's membership rows (fixed
 * order) and returns the caller's decision as it is now (review N2).
 */
async function freshDecision(
  tx: DbOrTx,
  by: Caller,
  target: Target,
  userId?: string,
  operation?: "delete",
) {
  const [row] = await tx
    .select()
    .from(project)
    .where(
      and(eq(project.id, target.projectId), eq(project.organizationId, target.organizationId)),
    );
  if (!row) throw new ApiError("not_found", "No such project.");
  return recheck(tx, by, "project.share", projectResource(row), {
    operation,
    others: userId === undefined ? [] : [userId],
  });
}

/**
 * Review N10: what a project-level removal or demotion takes back. Only the invites the person
 * made for this project, and only when they keep no organization role (an organization admin's
 * invites rest on that role, which this change does not touch).
 */
async function revokeProjectInvites(tx: DbOrTx, target: Target, userId: string): Promise<number> {
  if (await hasOrgRole(tx, target, userId)) return 0;
  return revokeInvitesCreatedBy(tx, target, userId);
}

async function hasOrgRole(tx: DbOrTx, target: Target, userId: string): Promise<boolean> {
  const [orgRole] = await tx
    .select({ role: member.role })
    .from(member)
    .where(and(eq(member.organizationId, target.organizationId), eq(member.userId, userId)));
  return orgRole !== undefined;
}

async function lockMember(tx: DbOrTx, projectId: string, userId: string) {
  const [row] = await tx
    .select({ role: projectMember.role, createdAt: projectMember.createdAt })
    .from(projectMember)
    .where(and(eq(projectMember.projectId, projectId), eq(projectMember.userId, userId)))
    .for("update");
  if (!row) throw new ApiError("not_found", "No such project member.");
  return { role: asProjectRole(row.role), createdAt: row.createdAt };
}

/**
 * Changes someone else's project role. Both the current and the new role must be within what
 * the decision may grant (design §7.3); nobody changes their own role.
 */
export async function updateRole(
  db: Db,
  by: Caller,
  decision: Decision,
  target: Target,
  userId: string,
  role: ProjectRole,
): Promise<{ member: ProjectMember; invitesRevoked: number }> {
  if (by.type === "user" && by.id === userId) {
    throw new ApiError("forbidden", "You cannot change your own role.");
  }
  return db.transaction(async (tx) => {
    const fresh = await freshDecision(tx, by, target, userId);
    const current = await lockMember(tx, target.projectId, userId);
    if (
      !canGrant(decision, effectiveProjectRole(current.role)) ||
      !canGrant(decision, effectiveProjectRole(role)) ||
      !canGrant(fresh, effectiveProjectRole(current.role)) ||
      !canGrant(fresh, effectiveProjectRole(role))
    ) {
      throw new ApiError("forbidden", "You cannot give or take away a role above your own.");
    }
    let invitesRevoked = 0;
    if (current.role !== role) {
      // A lowered role also takes back the invites the person handed out here (review H3,
      // N10).
      if (rank(effectiveProjectRole(role)) < rank(effectiveProjectRole(current.role))) {
        invitesRevoked = await revokeProjectInvites(tx, target, userId);
      }
      await tx
        .update(projectMember)
        .set({ role })
        .where(
          and(eq(projectMember.projectId, target.projectId), eq(projectMember.userId, userId)),
        );
      await record(tx, by, {
        action: "project_member.update",
        organizationId: target.organizationId,
        projectId: target.projectId,
        targetType: "user",
        targetId: userId,
        meta: { from: current.role, to: role, invitesRevoked },
      });
    }
    const [u] = await tx
      .select({ name: user.name, email: user.email })
      .from(user)
      .where(eq(user.id, userId));
    return {
      member: {
        userId,
        name: u?.name ?? "",
        email: u?.email ?? "",
        role,
        createdAt: current.createdAt.toISOString(),
      },
      invitesRevoked,
    };
  });
}

export interface RemovedProjectMember extends JoinedThroughInvites {
  /** The person's unrevoked invites for this project, revoked (none if they keep an org role). */
  invitesRevoked: number;
  /** Threads of this project that were assigned to them (none if they keep an org role). */
  threadsUnassigned: number;
}

/**
 * Removes a project member. `decision` null means the member is leaving on their own;
 * otherwise their current role must be one the decision may grant, then and now (review N2).
 * The invites the person created for this project are revoked in the same transaction unless
 * they keep an organization role (review H3, N10).
 */
/** The removal services also emit the `access_removed` unassignments (comments design §5.4). */
export interface ReleaseDeps {
  db: Db;
  events: Events;
}

export async function remove(
  deps: ReleaseDeps,
  by: Caller,
  decision: Decision | null,
  target: Target,
  userId: string,
): Promise<RemovedProjectMember> {
  return deps.db.transaction(async (tx) => {
    // Lock order (comments design §5.2): the threads assigned to them before membership rows.
    await lockAssignedThreads(tx, [target.projectId], userId);
    const fresh = decision === null ? null : await freshDecision(tx, by, target, userId, "delete");
    const current = await lockMember(tx, target.projectId, userId);
    if (
      decision !== null &&
      (!canGrant(decision, effectiveProjectRole(current.role)) ||
        !canGrant(fresh as Decision, effectiveProjectRole(current.role)))
    ) {
      throw new ApiError("forbidden", "You cannot remove someone whose role is above your own.");
    }
    await tx
      .delete(projectMember)
      .where(and(eq(projectMember.projectId, target.projectId), eq(projectMember.userId, userId)));
    const invitesRevoked = await revokeProjectInvites(tx, target, userId);
    const joined = await countJoinedThroughInvites(tx, target, userId);
    // Comments design §5.4: an organization role still gives access, so assignments stay.
    const { threadsUnassigned } = (await hasOrgRole(tx, target, userId))
      ? { threadsUnassigned: 0 }
      : await releasePerson(tx, deps, by, { type: "user", id: userId }, [target.projectId]);
    const result = { invitesRevoked, ...joined, threadsUnassigned };
    await record(tx, by, {
      action: "project_member.remove",
      organizationId: target.organizationId,
      projectId: target.projectId,
      targetType: "user",
      targetId: userId,
      meta: { role: current.role, self: decision === null, ...result },
    });
    return result;
  });
}

/** Revokes a guest of this project; their token stops working at once. */
export async function revokeGuest(
  deps: ReleaseDeps,
  by: Caller,
  target: Target,
  guestId: string,
): Promise<void> {
  await deps.db.transaction(async (tx) => {
    await freshDecision(tx, by, target, undefined, "delete");
    const [row] = await tx
      .select({ id: projectGuest.id, name: projectGuest.name, revokedAt: projectGuest.revokedAt })
      .from(projectGuest)
      .where(and(eq(projectGuest.id, guestId), eq(projectGuest.projectId, target.projectId)))
      .for("update");
    if (!row) throw new ApiError("not_found", "No such guest.");
    if (row.revokedAt) return;
    await tx.update(projectGuest).set({ revokedAt: new Date() }).where(eq(projectGuest.id, row.id));
    await releasePerson(tx, deps, by, { type: "guest", id: row.id }, [target.projectId]);
    await record(tx, by, {
      action: "guest.revoke",
      organizationId: target.organizationId,
      projectId: target.projectId,
      targetType: "guest",
      targetId: row.id,
      meta: { name: row.name },
    });
  });
}

function asProjectRole(role: string): ProjectRole {
  if (!isProjectRole(role)) throw new Error(`unexpected project_member.role "${role}"`);
  return role;
}
