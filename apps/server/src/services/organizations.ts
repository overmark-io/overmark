import { type Db, type DbOrTx, newId, schema, type Tx } from "@overmark/db";
import { ApiError, isOrgRole, type OrgRole } from "@overmark/shared";
import type { OrganizationMember } from "@overmark/shared/types";
import { and, asc, eq, inArray, isNull, type SQL, sql } from "drizzle-orm";
import { union } from "drizzle-orm/pg-core";
import type { Polar } from "../billing/polar";
import { live } from "../billing/state";
import type { Config } from "../config";
import type { Events } from "../events";
import { recheck } from "../permissions/recheck";
import { billingRow, startTrial } from "../plans";
import { parseApiKeyMetadata } from "./api-keys";
import { type Caller, record, SYSTEM_CALLER } from "./audit";
import { lockAssignedThreads, organizationProjectIds, releasePerson } from "./comments/release";
import { getSettings } from "./instance";

// Organizations are written by us with Drizzle, never through Better Auth's organization
// endpoints (design §2.1). Invariants: exactly one owner (unique index `member_one_owner_idx`),
// `member.role` is `owner` or `admin`. Permission checks happen in the routes, not here.

const {
  organization,
  member,
  memberInvite,
  user,
  apikey,
  invite,
  project,
  projectGuest,
  projectMember,
} = schema;

export const SLUG_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/;
const NAME_MAX = 80;

export interface Organization {
  id: string;
  name: string;
  slug: string;
  createdAt: string;
}

export type { OrganizationMember };

const toOrganization = (row: { id: string; name: string; slug: string; createdAt: Date }) => ({
  id: row.id,
  name: row.name,
  slug: row.slug,
  createdAt: row.createdAt.toISOString(),
});

function cleanName(name: string): string {
  const trimmed = name.trim();
  if (trimmed.length < 1 || trimmed.length > NAME_MAX) {
    throw new ApiError("validation", `The name must be 1 to ${NAME_MAX} characters.`);
  }
  return trimmed;
}

function checkSlug(slug: string): string {
  if (!SLUG_PATTERN.test(slug)) {
    throw new ApiError(
      "validation",
      "The slug must be 1 to 40 lower-case letters, digits or dashes, not starting or ending with a dash.",
    );
  }
  return slug;
}

/** "Acme & Co. GmbH" → "acme-co-gmbh"; falls back to "org" when nothing usable is left. */
export function slugify(name: string): string {
  const slug = name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/g, "");
  return slug || "org";
}

function isUniqueViolation(error: unknown, constraint?: string): boolean {
  const cause = (error as { cause?: unknown }).cause ?? error;
  const pg = cause as { code?: string; constraint_name?: string; constraint?: string };
  if (pg.code !== "23505") return false;
  return !constraint || (pg.constraint_name ?? pg.constraint) === constraint;
}

// Serialize creation and transfer to the same owner before counting their unpaid organizations.
async function checkUnpaidLimit(tx: Tx, ownerUserId: string, transfer = false) {
  await tx.select({ id: user.id }).from(user).where(eq(user.id, ownerUserId)).for("update");
  const [owned] = await tx.execute<{ n: number }>(
    sql`select count(*)::int as n from member m left join organization_billing b on b.organization_id=m.organization_id where m.user_id=${ownerUserId} and m.role='owner' and (b.polar_subscription_id is null or b.status not in ('active','past_due'))`,
  );
  if (owned && owned.n >= 3)
    throw new ApiError(
      "plan_limit_reached",
      transfer
        ? "The new owner can’t receive another unpaid organization."
        : "You can own up to three organizations without a subscription.",
      transfer ? {} : { limit: "unpaidOrganizations", used: owned.n, max: 3 },
    );
}

/**
 * Creates the organization with `ownerUserId` as its owner. Without a slug one is derived from
 * the name (with a random suffix if taken); an explicit slug that is taken → 409 `slug_taken`.
 */
export async function create(
  db: Db,
  by: Caller,
  input: { name: string; slug?: string | null },
  ownerUserId: string,
  options: { recheck?: Pick<Config, "cloud"> } = {},
): Promise<Organization> {
  const name = cleanName(input.name);
  const explicit = input.slug != null;
  const base = explicit ? checkSlug(input.slug as string) : slugify(name);

  for (let attempt = 0; attempt < 5; attempt++) {
    const slug = attempt === 0 ? base : `${base.slice(0, 33)}-${newId().slice(0, 6).toLowerCase()}`;
    if (attempt > 0 && !SLUG_PATTERN.test(slug)) continue;
    try {
      return await db.transaction(async (tx) => {
        if (options.recheck) {
          // Review V1: who may create organizations, and whether the caller is still the
          // instance admin, as they are now (the route decided from earlier reads).
          const { orgCreation } = await getSettings(tx, options.recheck);
          await recheck(tx, by, "org.create", { type: "instance", orgCreation });
          if (options.recheck.cloud) await checkUnpaidLimit(tx, ownerUserId);
        }
        const now = new Date();
        const [org] = await tx
          .insert(organization)
          .values({ id: newId(), name, slug, createdAt: now })
          .returning();
        if (!org) throw new Error("organization insert returned nothing");
        await tx.insert(member).values({
          id: newId(),
          organizationId: org.id,
          userId: ownerUserId,
          role: "owner",
          createdAt: now,
        });
        if (by.billing) await startTrial(tx, org.id, by.billing);
        await record(tx, by, {
          action: "org.create",
          organizationId: org.id,
          targetType: "organization",
          targetId: org.id,
          meta: { name, slug, ownerId: ownerUserId },
        });
        return toOrganization(org);
      });
    } catch (error) {
      if (!isUniqueViolation(error, "organization_slug_unique")) throw error;
      if (explicit) throw new ApiError("slug_taken", `The slug "${slug}" is already taken.`);
    }
  }
  throw new ApiError("slug_taken", "Could not find a free slug; please choose one.");
}

export async function update(
  db: Db,
  by: Caller,
  organizationId: string,
  patch: { name?: string; slug?: string },
): Promise<Organization> {
  return db.transaction(async (tx) => {
    const [before] = await tx
      .select()
      .from(organization)
      .where(eq(organization.id, organizationId))
      .for("update");
    if (!before) throw new ApiError("not_found", "No such organization.");
    // Review V1: the caller's right as it is now, not as the route saw it.
    await recheck(tx, by, "org.update", { type: "organization", organizationId });
    const set: { name?: string; slug?: string } = {};
    if (patch.name !== undefined) set.name = cleanName(patch.name);
    if (patch.slug !== undefined) set.slug = checkSlug(patch.slug);
    const changed = Object.fromEntries(
      (Object.keys(set) as (keyof typeof set)[])
        .filter((key) => set[key] !== before[key])
        .map((key) => [key, { from: before[key], to: set[key] }]),
    );
    if (Object.keys(changed).length === 0) return toOrganization(before);
    let after: typeof before | undefined;
    try {
      // A savepoint, so a taken slug does not abort the outer transaction.
      [after] = await tx.transaction((sp) =>
        sp.update(organization).set(set).where(eq(organization.id, organizationId)).returning(),
      );
    } catch (error) {
      if (isUniqueViolation(error, "organization_slug_unique")) {
        throw new ApiError("slug_taken", `The slug "${set.slug}" is already taken.`);
      }
      throw error;
    }
    if (!after) throw new ApiError("not_found", "No such organization.");
    await record(tx, by, {
      action: "org.update",
      organizationId,
      targetType: "organization",
      targetId: organizationId,
      meta: { changed },
    });
    return toOrganization(after);
  });
}

/**
 * Deletes the organization. Members, projects, invites, guests, branding and queued emails go
 * with it by foreign key; API keys have none (`reference_id`), so they are deleted here.
 */
export async function remove(
  db: Db,
  by: Caller,
  organizationId: string,
  polar?: Polar,
): Promise<void> {
  let revoked: string | null = null;
  if (by.billing) {
    const current = await db.transaction(async (tx) => {
      await recheck(tx, by, "org.delete", { type: "organization", organizationId });
      return billingRow(tx, organizationId, by.billing, "share");
    });
    if (live(current) && current.polarSubscriptionId) {
      if (!polar) throw new ApiError("billing_unavailable", "Billing unavailable.");
      const response = await polar.revoke(current.polarSubscriptionId);
      if (response.id !== current.polarSubscriptionId || response.status !== "canceled")
        throw new ApiError("billing_unavailable", "Polar did not confirm cancellation.");
      revoked = response.id;
    }
  }
  await db.transaction(async (tx) => {
    const [org] = await tx
      .select({ id: organization.id })
      .from(organization)
      .where(eq(organization.id, organizationId))
      .for("update");
    if (!org) throw new ApiError("not_found", "No such organization.");
    await recheck(tx, by, "org.delete", { type: "organization", organizationId });
    if (by.billing) {
      const current = await billingRow(tx, organizationId, by.billing, "update");
      if (live(current) && current.polarSubscriptionId !== revoked)
        throw new ApiError("conflict", "Subscription changed. Try again.");
    }
    await tx.delete(apikey).where(eq(apikey.referenceId, organizationId));
    await tx.delete(organization).where(eq(organization.id, organizationId));
    await tx.delete(schema.auditLog).where(eq(schema.auditLog.organizationId, organizationId));
    await record(tx, SYSTEM_CALLER, { action: "org.delete", organizationId });
  });
}

/** The organizations `userId` is a member of, with their role, oldest membership first. */
export async function listForUser(
  db: DbOrTx,
  userId: string,
): Promise<(Organization & { role: OrgRole })[]> {
  const rows = await db
    .select({
      id: organization.id,
      name: organization.name,
      slug: organization.slug,
      createdAt: organization.createdAt,
      role: member.role,
    })
    .from(member)
    .innerJoin(organization, eq(organization.id, member.organizationId))
    .where(eq(member.userId, userId))
    .orderBy(asc(member.createdAt), asc(organization.id));
  return rows.map((row) => ({ ...toOrganization(row), role: asOrgRole(row.role) }));
}

/** Every organization on the instance (instance admin view). */
export async function listAll(
  db: DbOrTx,
): Promise<(Organization & { memberCount: number; projectCount: number })[]> {
  const rows = await db
    .select({
      id: organization.id,
      name: organization.name,
      slug: organization.slug,
      createdAt: organization.createdAt,
      // Spelled out: Drizzle leaves columns unqualified inside raw subqueries.
      memberCount: sql<number>`(select count(*)::int from "member" m where m.organization_id = "organization"."id")`,
      projectCount: sql<number>`(select count(*)::int from "project" p where p.organization_id = "organization"."id")`,
    })
    .from(organization)
    .orderBy(asc(organization.createdAt), asc(organization.id));
  return rows.map((row) => ({
    ...toOrganization(row),
    memberCount: row.memberCount,
    projectCount: row.projectCount,
  }));
}

export async function listMembers(
  db: DbOrTx,
  organizationId: string,
): Promise<OrganizationMember[]> {
  const rows = await db
    .select({
      userId: member.userId,
      name: user.name,
      email: user.email,
      role: member.role,
      createdAt: member.createdAt,
    })
    .from(member)
    .innerJoin(user, eq(user.id, member.userId))
    .where(eq(member.organizationId, organizationId))
    // Owner first, then by join time. Without the first key, an owner and an admin created in
    // the same millisecond come back in id order, which is random.
    .orderBy(sql`(${member.role} = 'owner') desc`, asc(member.createdAt), asc(member.userId));
  return rows.map((row) => ({
    ...row,
    role: asOrgRole(row.role),
    createdAt: row.createdAt.toISOString(),
  }));
}

/**
 * Adds `userId` as an organization admin inside the caller's transaction (invite acceptance,
 * which checks plan limits and writes the audit row). Returns false when already a member.
 */
export async function addMember(
  tx: DbOrTx,
  organizationId: string,
  userId: string,
  inviteId?: string,
): Promise<boolean> {
  const inserted = await tx
    .insert(member)
    .values({ id: newId(), organizationId, userId, role: "admin", createdAt: new Date() })
    .onConflictDoNothing({ target: [member.organizationId, member.userId] })
    .returning({ id: member.id });
  const row = inserted[0];
  // Review V3: remember the invite, so a removal of its creator can count who came in by it.
  if (row && inviteId) await tx.insert(memberInvite).values({ memberId: row.id, inviteId });
  return row !== undefined;
}

/**
 * Who got in through the removed person's invites and is still there (review N10). They stay,
 * as people who joined through a revoked link always do (design §12 question 7); the remover is
 * told, and decides one by one.
 */
export interface JoinedThroughInvites {
  /**
   * Accounts that came in through one of the person's invites and still hold what it gave:
   * organization members (organization invites) and project roles (project invites).
   */
  joinedThroughInvites: number;
  /** Name-only guests, not revoked, created from one of the person's invites. */
  guestsCreated: number;
}

export interface RemovedMember extends JoinedThroughInvites {
  /** Project roles the person held in this organization's projects, now deleted (review H2). */
  projectRolesRemoved: number;
  /** Unrevoked invites the person had created in this organization, now revoked (review H3). */
  invitesRevoked: number;
  /**
   * API keys of this organization the person created. Keys belong to the organization and keep
   * working; the remover decides whether to delete them.
   */
  apiKeysCreated: number;
  /** Threads in this organization's projects that were assigned to them, now unassigned. */
  threadsUnassigned: number;
}

/**
 * Removes a member, or lets one leave (`by` is the member). The owner cannot be removed
 * (409 `owner_required`), only replaced by transfer. In the same transaction the person also
 * loses every project role in this organization and every invite they created here is revoked,
 * so nothing they held or handed out outlives the removal.
 */
export async function removeMember(
  deps: { db: Db; events: Events },
  by: Caller,
  organizationId: string,
  userId: string,
): Promise<RemovedMember> {
  return deps.db.transaction(async (tx) => {
    // Lock order (comments design §5.2): the threads assigned to them, then membership rows.
    const projectIds = await organizationProjectIds(tx, organizationId);
    await lockAssignedThreads(tx, projectIds, userId);
    // Locks the remover's and the member's rows, in the fixed order, and checks the remover
    // still may (review N2).
    await recheck(
      tx,
      by,
      "org.member.manage",
      { type: "organization", organizationId },
      {
        others: [userId],
        operation: "delete",
      },
    );
    const [row] = await tx
      .select({ id: member.id, role: member.role })
      .from(member)
      .where(and(eq(member.organizationId, organizationId), eq(member.userId, userId)))
      .for("update");
    if (!row) throw new ApiError("not_found", "No such member.");
    if (row.role === "owner") {
      throw new ApiError(
        "owner_required",
        "The organization owner cannot be removed; transfer ownership first.",
      );
    }
    if (by.billing) {
      const current = await billingRow(tx, organizationId, by.billing, "share");
      if (current.billingUserId === userId && live(current) && !current.cancelAtPeriodEnd)
        throw new ApiError("conflict", "Cancel the subscription before removing its payer.");
    }
    await tx.delete(member).where(eq(member.id, row.id));
    const projectRoles = await tx
      .delete(projectMember)
      .where(
        and(
          eq(projectMember.userId, userId),
          inArray(
            projectMember.projectId,
            tx
              .select({ id: project.id })
              .from(project)
              .where(eq(project.organizationId, organizationId)),
          ),
        ),
      )
      .returning({ projectId: projectMember.projectId });
    const invitesRevoked = await revokeInvitesCreatedBy(tx, { organizationId }, userId);
    const apiKeysCreated = await countApiKeysCreatedBy(tx, organizationId, userId);
    const joined = await countJoinedThroughInvites(tx, { organizationId }, userId);
    const { threadsUnassigned } = await releasePerson(
      tx,
      deps,
      by,
      { type: "user", id: userId },
      projectIds,
    );
    const result = {
      projectRolesRemoved: projectRoles.length,
      invitesRevoked,
      apiKeysCreated,
      ...joined,
      threadsUnassigned,
    };
    await record(tx, by, {
      action: "member.remove",
      organizationId,
      targetType: "user",
      targetId: userId,
      meta: { role: row.role, self: by.type === "user" && by.id === userId, ...result },
    });
    return result;
  });
}

/** Where to revoke or count: the whole organization, or one of its projects. */
export interface InviteScope {
  organizationId: string;
  projectId?: string;
}

const inviteScope = (scope: InviteScope) =>
  and(
    eq(invite.organizationId, scope.organizationId),
    scope.projectId === undefined ? undefined : eq(invite.projectId, scope.projectId),
  );

/**
 * Revokes every unrevoked invite that `userId` created in the organization (organization and
 * project invites alike), or only in one project. Called when that person loses their place or
 * authority (review H3): a link made before is otherwise a standing way back in. Returns how
 * many were revoked.
 */
export async function revokeInvitesCreatedBy(
  tx: DbOrTx,
  scope: InviteScope,
  userId: string,
): Promise<number> {
  const revoked = await tx
    .update(invite)
    .set({ revokedAt: new Date() })
    .where(and(inviteScope(scope), eq(invite.invitedBy, userId), isNull(invite.revokedAt)))
    .returning({ id: invite.id });
  return revoked.length;
}

/** People and guests who are in through `userId`'s invites in the scope (review N10). */
export async function countJoinedThroughInvites(
  tx: DbOrTx,
  scope: InviteScope,
  userId: string,
): Promise<JoinedThroughInvites> {
  return countJoinedThrough(tx, and(inviteScope(scope), eq(invite.invitedBy, userId)));
}

/** `countJoinedThroughInvites` for the invites matching `which` (a condition on `invite`). */
export async function countJoinedThrough(
  tx: DbOrTx,
  which: SQL | undefined,
): Promise<JoinedThroughInvites> {
  const theirs = tx.select({ id: invite.id }).from(invite).where(which);
  // Distinct people: project roles from their project invites, and organization memberships
  // from their organization invites (`member_invite` rows go with the membership, so these are
  // people still in the organization; review V3).
  const projectPeople = tx
    .select({ userId: projectMember.userId })
    .from(projectMember)
    .where(inArray(projectMember.inviteId, theirs));
  const orgPeople = tx
    .select({ userId: member.userId })
    .from(memberInvite)
    .innerJoin(member, eq(member.id, memberInvite.memberId))
    .where(inArray(memberInvite.inviteId, theirs));
  const people = union(projectPeople, orgPeople).as("people");
  const [members] = await tx.select({ n: sql<number>`count(*)::int` }).from(people);
  const [guests] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(projectGuest)
    .where(and(inArray(projectGuest.inviteId, theirs), isNull(projectGuest.revokedAt)));
  return { joinedThroughInvites: members?.n ?? 0, guestsCreated: guests?.n ?? 0 };
}

/**
 * How many of the organization's API keys `userId` created (`metadata.createdBy`); or, with a
 * condition on `apikey` instead of an id, of the keys it matches. Counts keys
 * that were accepted (their audit row exists) or are older than a minute (a crash residue,
 * D11); a key whose creation is still in flight is decided after this removal and refused.
 */
export async function countApiKeysCreatedBy(
  tx: DbOrTx,
  organizationId: string | SQL,
  userId: string,
): Promise<number> {
  const keys = await tx
    .select({ metadata: apikey.metadata })
    .from(apikey)
    .where(
      and(
        typeof organizationId === "string"
          ? eq(apikey.referenceId, organizationId)
          : organizationId,
        sql`(${apikey.createdAt} < (now() at time zone 'UTC') - interval '1 minute' or exists (
          select 1 from audit_log a
          where a.action = 'apikey.create' and a.target_id = ${apikey.id}))`,
      ),
    );
  return keys.filter((key) => parseApiKeyMetadata(key.metadata).createdBy === userId).length;
}

/**
 * Makes `toUserId`, who must already be an admin of the organization, its owner; the old owner
 * becomes an admin. One transaction; the unique owner index backs it.
 */
export async function transferOwnership(
  db: Db,
  by: Caller,
  organizationId: string,
  toUserId: string,
  cloud = false,
): Promise<{ ownerId: string }> {
  return db.transaction(async (tx) => {
    // Every member row, in id order (the lock order of `recheck`), then the caller's right
    // again (review N2).
    const rows = await tx
      .select({ id: member.id, userId: member.userId, role: member.role })
      .from(member)
      .where(eq(member.organizationId, organizationId))
      .orderBy(asc(member.id))
      .for("update");
    await recheck(tx, by, "org.transfer", { type: "organization", organizationId });
    const owner = rows.find((row) => row.role === "owner");
    if (!owner) throw new ApiError("not_found", "No such organization.");
    const target = rows.find((row) => row.userId === toUserId);
    if (target?.role !== "admin") {
      throw new ApiError(
        "validation",
        "Ownership can only be transferred to an existing admin of the organization.",
      );
    }
    if (cloud && (!by.billing || !live(await billingRow(tx, organizationId, by.billing, "share"))))
      await checkUnpaidLimit(tx, toUserId, true);
    // Demote first: the partial unique index allows only one owner at any moment.
    await tx.update(member).set({ role: "admin" }).where(eq(member.id, owner.id));
    await tx.update(member).set({ role: "owner" }).where(eq(member.id, target.id));
    await record(tx, by, {
      action: "org.transfer",
      organizationId,
      targetType: "user",
      targetId: toUserId,
      meta: { from: owner.userId, to: toUserId },
    });
    return { ownerId: toUserId };
  });
}

function asOrgRole(role: string): OrgRole {
  if (!isOrgRole(role)) throw new Error(`unexpected member.role "${role}"`);
  return role;
}
