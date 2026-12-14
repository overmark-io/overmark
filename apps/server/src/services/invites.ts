import { type Db, type DbOrTx, newId, schema } from "@overmark/db";
import {
  ApiError,
  type CreateInviteBody,
  canGrant,
  type Decision,
  type EffectiveRole,
  effectiveProjectRole,
  isProjectRole,
  originAllowed,
  type ProjectRole,
  type Resource,
  rank,
} from "@overmark/shared";
import type { Invite, InviteLookup, InviteScope, InviteStatus } from "@overmark/shared/types";
import { and, count, desc, eq, gt, isNull, lt, or, type SQL, sql } from "drizzle-orm";
import type { Auth } from "../auth/auth";
import { mintSession } from "../auth/mint-session";
import type { Config } from "../config";
import type { Limiter } from "../http/rate-limit";
import { inviteUrl, sendInviteEmail } from "../mail/invites";
import type { Mailer } from "../mail/types";
import { recheck } from "../permissions/recheck";
import type { Plans } from "../plans";
import { assertWritable, billingRow } from "../plans";
import { generateToken, hashToken } from "../tokens";
import { projectResource } from "./access";
import { type Caller, record } from "./audit";
import { resolveBranding } from "./branding";
import { addMember } from "./organizations";

// Organization and project invites, by email or by link (design §6). Only the token's hash is
// stored; the clear token leaves once, in the response or the email. Acceptance consumes a use
// with one conditional UPDATE, so max uses hold under concurrent acceptance.

const { invite, member, organization, project, projectGuest, projectMember, user } = schema;

export const DEFAULT_EXPIRY_DAYS = { email: 7, link: 30 } as const;
const DAY_MS = 86_400_000;

export type { Invite, InviteScope, InviteStatus };

/** Where an invite leads: the organization, or one of its projects. Loaded by the route. */
export type InviteTarget =
  | { scope: "organization"; organizationId: string; organizationName: string }
  | {
      scope: "project";
      organizationId: string;
      organizationName: string;
      projectId: string;
      projectName: string;
    };

type InviteRow = typeof invite.$inferSelect;

export function inviteStatus(row: InviteRow, now = new Date()): InviteStatus {
  if (row.revokedAt) return "revoked";
  if (row.maxUses !== null && row.uses >= row.maxUses) return "used";
  if (row.expiresAt <= now) return "expired";
  return "pending";
}

function toInvite(row: InviteRow, inviter: { id: string; name: string } | null): Invite {
  return {
    id: row.id,
    scope: row.projectId ? "project" : "organization",
    organizationId: row.organizationId,
    projectId: row.projectId,
    role: row.role as ProjectRole,
    type: row.email ? "email" : "link",
    email: row.email,
    expiresAt: row.expiresAt.toISOString(),
    maxUses: row.maxUses,
    uses: row.uses,
    revokedAt: row.revokedAt?.toISOString() ?? null,
    invitedBy: inviter,
    createdAt: row.createdAt.toISOString(),
    status: inviteStatus(row),
  };
}

/** The role an invite grants, as an effective role (organization invites are always admin). */
export function grantedRole(scope: InviteScope, role: ProjectRole): EffectiveRole {
  return scope === "organization" ? "org_admin" : effectiveProjectRole(role);
}

/** Invites of exactly this target: an organization's own (project null) or one project's. */
function targetCondition(target: InviteTarget): SQL {
  return and(
    eq(invite.organizationId, target.organizationId),
    target.scope === "project" ? eq(invite.projectId, target.projectId) : isNull(invite.projectId),
  ) as SQL;
}

/**
 * What `userId` already holds on the target, as an effective role, ignoring the instance admin
 * (who is never a member). Organization roles cover every project of the organization.
 */
async function heldRole(
  db: DbOrTx,
  target: { organizationId: string; projectId: string | null },
  userId: string,
): Promise<EffectiveRole | null> {
  const [m] = await db
    .select({ role: member.role })
    .from(member)
    .where(and(eq(member.organizationId, target.organizationId), eq(member.userId, userId)));
  if (m) return m.role === "owner" ? "org_owner" : "org_admin";
  if (!target.projectId) return null;
  const [pm] = await db
    .select({ role: projectMember.role })
    .from(projectMember)
    .where(and(eq(projectMember.projectId, target.projectId), eq(projectMember.userId, userId)));
  return pm && isProjectRole(pm.role) ? effectiveProjectRole(pm.role) : null;
}

export interface CreateInviteDeps {
  limiter: Limiter;
  db: Db;
  mailer: Mailer;
  config: Pick<Config, "publicUrl">;
}

export interface CreatedInvite {
  invite: Invite;
  /** The link to copy; null when the invite went out by email. Never shown again. */
  link: string | null;
  emailed: boolean;
}

export async function create(
  deps: CreateInviteDeps,
  by: Caller,
  decision: Decision,
  target: InviteTarget,
  body: CreateInviteBody,
): Promise<CreatedInvite> {
  if (target.scope === "organization" && body.role !== "admin") {
    throw new ApiError("validation", "Organization invites can only make people admins.", {
      field: "role",
    });
  }
  const role = grantedRole(target.scope, body.role);
  if (!canGrant(decision, role)) {
    throw new ApiError("forbidden", "You cannot invite someone to a role above your own.");
  }
  const days = body.expiresInDays ?? DEFAULT_EXPIRY_DAYS[body.type];
  const expiresAt = new Date(Date.now() + days * DAY_MS);
  const email = body.type === "email" ? body.email.toLowerCase() : null;
  const maxUses = body.type === "email" ? 1 : (body.maxUses ?? null);
  const token = generateToken("omi_");
  const projectId = target.scope === "project" ? target.projectId : null;
  const inviterId = by.type === "user" ? by.id : null;

  return deps.db.transaction(async (tx) => {
    // Review N2: the caller's role as it is now, locked until this invite is committed.
    const fresh = await recheck(
      tx,
      by,
      target.scope === "organization" ? "org.member.manage" : "project.share",
      await inviteResource(tx, target),
    );
    if (!canGrant(fresh, role)) {
      throw new ApiError("forbidden", "You cannot invite someone to a role above your own.");
    }
    let revokedPrevious = 0;
    if (email) {
      const [existing] = await tx
        .select({ id: user.id })
        .from(user)
        .where(sql`lower(${user.email}) = ${email}`);
      if (existing) {
        const held = await heldRole(
          tx,
          { organizationId: target.organizationId, projectId },
          existing.id,
        );
        if (held && rank(held) >= rank(role)) {
          throw new ApiError(
            "already_member",
            "This person already has this role or a higher one.",
          );
        }
      }
      const revoked = await tx
        .update(invite)
        .set({ revokedAt: new Date() })
        .where(and(targetCondition(target), eq(invite.email, email), isNull(invite.revokedAt)))
        .returning({ id: invite.id });
      revokedPrevious = revoked.length;
    }

    const [row] = await tx
      .insert(invite)
      .values({
        id: newId(),
        organizationId: target.organizationId,
        projectId,
        role: body.role,
        email,
        tokenHash: hashToken(token),
        emailed: false,
        invitedBy: inviterId,
        expiresAt,
        maxUses,
      })
      .returning();
    if (!row) throw new Error("invite insert returned nothing");

    let inviter: { id: string; name: string } | null = null;
    if (inviterId) {
      const [u] = await tx.select({ name: user.name }).from(user).where(eq(user.id, inviterId));
      inviter = { id: inviterId, name: u?.name ?? "" };
    }

    let emailed = false;
    if (email) {
      const common = { to: email, token, inviterName: inviter?.name ?? null, expiresAt };
      if (
        by.billing &&
        deps.mailer.enabled &&
        (await billingRow(tx, target.organizationId, by.billing)).status === "trialing"
      )
        deps.limiter.hit("inviteEmailsTrial", target.organizationId);
      const { queued } = await sendInviteEmail(
        deps,
        tx,
        target.scope === "organization"
          ? { ...target, ...common, role: "admin" }
          : { ...target, ...common, role: body.role },
      );
      emailed = queued;
      if (emailed) await tx.update(invite).set({ emailed: true }).where(eq(invite.id, row.id));
    }

    await record(tx, by, {
      action: "invite.create",
      organizationId: target.organizationId,
      projectId,
      targetType: "invite",
      targetId: row.id,
      meta: {
        type: email ? "email" : "link",
        role: body.role,
        email,
        maxUses,
        expiresAt: expiresAt.toISOString(),
        emailed,
        ...(revokedPrevious > 0 ? { revokedPrevious } : {}),
      },
    });
    return {
      invite: toInvite({ ...row, emailed }, inviter),
      link: emailed ? null : inviteUrl(deps.config, token),
      emailed,
    };
  });
}

/** The permission resource of an invite target, read inside the caller's transaction. */
async function inviteResource(tx: DbOrTx, target: InviteTarget): Promise<Resource> {
  if (target.scope === "organization") {
    return { type: "organization", organizationId: target.organizationId };
  }
  const [row] = await tx
    .select()
    .from(project)
    .where(
      and(eq(project.id, target.projectId), eq(project.organizationId, target.organizationId)),
    );
  if (!row) throw new ApiError("not_found", "No such project.");
  return projectResource(row);
}

/** Every invite of the target, newest first. */
export async function list(db: DbOrTx, target: InviteTarget): Promise<Invite[]> {
  const rows = await db
    .select({ invite, inviterName: user.name })
    .from(invite)
    .leftJoin(user, eq(user.id, invite.invitedBy))
    .where(targetCondition(target))
    .orderBy(desc(invite.createdAt), desc(invite.id));
  return rows.map(({ invite: row, inviterName }) =>
    toInvite(row, row.invitedBy ? { id: row.invitedBy, name: inviterName ?? "" } : null),
  );
}

/** Revokes an invite of this target (404 for an invite of any other). People who joined stay. */
export async function revoke(
  db: Db,
  by: Caller,
  target: InviteTarget,
  inviteId: string,
): Promise<void> {
  await db.transaction(async (tx) => {
    await recheck(
      tx,
      by,
      target.scope === "organization" ? "org.member.manage" : "project.share",
      await inviteResource(tx, target),
      { operation: "delete" },
    );
    const [row] = await tx
      .select({ id: invite.id, revokedAt: invite.revokedAt })
      .from(invite)
      .where(and(eq(invite.id, inviteId), targetCondition(target)))
      .for("update");
    if (!row) throw new ApiError("not_found", "No such invite.");
    if (row.revokedAt) return;
    await tx.update(invite).set({ revokedAt: new Date() }).where(eq(invite.id, row.id));
    await record(tx, by, {
      action: "invite.revoke",
      organizationId: target.organizationId,
      projectId: target.scope === "project" ? target.projectId : null,
      targetType: "invite",
      targetId: row.id,
    });
  });
}

interface FoundInvite {
  row: InviteRow;
  organizationName: string;
  project: { id: string; name: string; allowedDomains: string[] } | null;
  inviterName: string | null;
}

async function findByToken(db: DbOrTx, token: string): Promise<FoundInvite> {
  const [found] = await db
    .select({
      row: invite,
      organizationName: organization.name,
      projectName: project.name,
      allowedDomains: project.allowedDomains,
      inviterName: user.name,
    })
    .from(invite)
    .innerJoin(organization, eq(organization.id, invite.organizationId))
    .leftJoin(project, eq(project.id, invite.projectId))
    .leftJoin(user, eq(user.id, invite.invitedBy))
    .where(eq(invite.tokenHash, hashToken(token)));
  if (!found) throw new ApiError("invite_not_found", "This invite does not exist.");
  const { row } = found;
  return {
    row,
    organizationName: found.organizationName,
    project:
      row.projectId && found.projectName !== null
        ? { id: row.projectId, name: found.projectName, allowedDomains: found.allowedDomains ?? [] }
        : null,
    inviterName: found.inviterName,
  };
}

function assertUsable(row: InviteRow): void {
  const status = inviteStatus(row);
  if (status !== "pending") {
    throw new ApiError("invite_unavailable", `This invite is ${status}.`, { reason: status });
  }
}

/** Consumes one use, or throws 410 when another request took the last one first. */
async function consume(tx: DbOrTx, inviteId: string): Promise<void> {
  const rows = await tx
    .update(invite)
    .set({ uses: sql`${invite.uses} + 1` })
    .where(
      and(
        eq(invite.id, inviteId),
        isNull(invite.revokedAt),
        gt(invite.expiresAt, sql`now()`),
        or(isNull(invite.maxUses), lt(invite.uses, invite.maxUses)),
      ),
    )
    .returning({ id: invite.id });
  if (rows.length === 0) {
    throw new ApiError("invite_unavailable", "This invite is no longer available.", {
      reason: "unavailable",
    });
  }
}

export type { InviteLookup };

const isGuestInvite = (row: InviteRow) =>
  row.projectId !== null && row.email === null && row.role === "reporter";

/** Public: what the invite page shows to the holder of the token (design §6.3). */
export async function lookup(db: DbOrTx, token: string, publicUrl: string): Promise<InviteLookup> {
  const found = await findByToken(db, token);
  const { row } = found;
  assertUsable(row);
  let accountExists: boolean | null = null;
  if (row.email) {
    const [u] = await db
      .select({ id: user.id })
      .from(user)
      .where(sql`lower(${user.email}) = ${row.email}`);
    accountExists = Boolean(u);
  }
  return {
    invite: {
      scope: row.projectId ? "project" : "organization",
      role: row.role as ProjectRole,
      type: row.email ? "email" : "link",
      email: row.email,
      expiresAt: row.expiresAt.toISOString(),
      organization: { name: found.organizationName },
      project: found.project ? { id: found.project.id, name: found.project.name } : null,
      invitedBy: found.inviterName !== null ? { name: found.inviterName } : null,
    },
    branding: await resolveBranding(
      db,
      { organizationId: row.organizationId, projectId: row.projectId },
      { publicUrl },
    ),
    guestAllowed: isGuestInvite(row),
    accountExists,
    newAccountByName: row.email !== null && row.emailed && accountExists === false,
  };
}

export interface AcceptDeps {
  config: Pick<Config, "billing">;
  db: Db;
  auth: Auth;
  plans: Plans;
}

/** The person accepting: a signed-in user, or nobody. */
export type Accepter =
  | { type: "user"; userId: string; email: string; label: string; ip: string | null }
  | { type: "anonymous"; ip: string | null };

export interface AcceptResult {
  membership: {
    scope: InviteScope;
    organizationId: string;
    projectId: string | null;
    role: ProjectRole;
  };
  alreadyMember: boolean;
  /** Only for a brand-new account created from an emailed invite. */
  session?: { token: string; setCookie: string };
}

/** Design §6.4. */
export async function accept(
  deps: AcceptDeps,
  who: Accepter,
  token: string,
  name: string | undefined,
): Promise<AcceptResult> {
  const { row } = await findByToken(deps.db, token);
  assertUsable(row);

  if (who.type === "user") {
    if (row.email && row.email !== who.email.toLowerCase()) {
      throw new ApiError("invite_email_mismatch", "This invite is for another email address.");
    }
    return grant(deps, row, { userId: who.userId, label: who.label, ip: who.ip });
  }

  // Nobody signed in: only an invite that reached a brand-new address solely through our email
  // may create the account (the token proves the mailbox). Never sign in an existing account.
  if (!row.email || !row.emailed) {
    throw new ApiError("sign_in_required", "Sign in or create an account to accept this invite.");
  }
  const [existing] = await deps.db
    .select({ id: user.id })
    .from(user)
    .where(sql`lower(${user.email}) = ${row.email}`);
  if (existing) {
    throw new ApiError("sign_in_required", "Sign in with this email address to accept the invite.");
  }
  if (!name) {
    throw new ApiError("validation", "Your name is required to create the account.", {
      field: "name",
    });
  }
  if (deps.config.billing)
    await assertWritable(deps.db, row.organizationId, "org.member.manage", deps.config.billing);
  const minted = await mintSession(deps.auth, row.email, name);
  const result = await grant(deps, row, { userId: minted.userId, label: row.email, ip: who.ip });
  return { ...result, session: { token: minted.bearer, setCookie: minted.setCookie } };
}

/** Steps 1–4 of design §6.4, in one transaction. */
async function grant(
  { db, plans, config }: AcceptDeps,
  row: InviteRow,
  who: { userId: string; label: string; ip: string | null },
): Promise<AcceptResult> {
  const scope: InviteScope = row.projectId ? "project" : "organization";
  const role = row.role as ProjectRole;
  const membership = { scope, organizationId: row.organizationId, projectId: row.projectId, role };
  const caller: Caller = {
    billing: config.billing,
    type: "user",
    id: who.userId,
    label: who.label,
    via: scope === "project" ? "project" : "organization",
    ip: who.ip,
  };
  return db.transaction(async (tx) => {
    // Serialises acceptances by the same person, so the comparison below stays true.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`accept:${who.userId}`}))`);
    const held = await heldRole(tx, row, who.userId);
    const target = grantedRole(scope, role);
    if (held && rank(held) >= rank(target)) return { membership, alreadyMember: true };

    if (scope === "organization") {
      // Serialises member additions, so the plan-limit count cannot be raced. Taken before the
      // invite row (consume), the order every other writer of both uses.
      await tx.execute(
        sql`select 1 from "organization" where id = ${row.organizationId} for update`,
      );
    }
    if (config.billing)
      await assertWritable(tx, row.organizationId, "org.member.manage", config.billing);
    await consume(tx, row.id);

    if (scope === "organization") {
      const [members] = await tx
        .select({ n: count() })
        .from(member)
        .where(eq(member.organizationId, row.organizationId));
      await plans.assertWithin(tx, row.organizationId, "members", members?.n ?? 0);
      await addMember(tx, row.organizationId, who.userId, row.id);
    } else {
      await tx
        .insert(projectMember)
        .values({ projectId: row.projectId as string, userId: who.userId, role, inviteId: row.id })
        .onConflictDoUpdate({
          target: [projectMember.projectId, projectMember.userId],
          set: { role, inviteId: row.id },
          // Never lowers a role, even if a concurrent grant raised it meanwhile.
          setWhere: sql`${roleRankSql(sql`${projectMember.role}`)} < ${roleRankSql(sql`excluded.role`)}`,
        });
    }
    await record(tx, caller, {
      action: "invite.accept",
      organizationId: row.organizationId,
      projectId: row.projectId,
      targetType: "invite",
      targetId: row.id,
      meta: { role, scope, from: held },
    });
    return { membership, alreadyMember: false };
  });
}

function roleRankSql(column: SQL): SQL {
  return sql`(case ${column} when 'admin' then 3 when 'moderator' then 2 else 1 end)`;
}

export interface CreatedGuest {
  guest: { id: string; name: string; projectId: string };
  token: string;
}

/** Design §6.5: a name-only reporter on one project, from a project reporter link invite. */
export async function joinAsGuest(
  deps: { db: Db; config: Pick<Config, "billing"> },
  token: string,
  name: string,
  request: {
    origin: string | null;
    ownOrigins: string[];
    ip: string | null;
    /** The widget's project (comments design §8.2): an invite to another project is 404. */
    projectId?: string;
  },
): Promise<CreatedGuest> {
  const found = await findByToken(deps.db, token);
  const { row } = found;
  if (request.projectId !== undefined && row.projectId !== request.projectId) {
    throw new ApiError("invite_not_found", "This invite does not exist.");
  }
  if (!isGuestInvite(row) || !found.project) {
    throw new ApiError("forbidden", "This invite does not allow joining as a guest.");
  }
  assertUsable(row);
  const { origin } = request;
  if (origin && !request.ownOrigins.includes(origin)) {
    if (!originAllowed(found.project.allowedDomains, origin)) {
      throw new ApiError("origin_not_allowed", "This site is not allowed for this project.");
    }
  }
  const guestToken = generateToken("omg_");
  const projectId = found.project.id;
  return deps.db.transaction(async (tx) => {
    if (deps.config.billing)
      await assertWritable(tx, row.organizationId, "project.share", deps.config.billing);
    await consume(tx, row.id);
    const id = newId();
    await tx.insert(projectGuest).values({
      id,
      projectId,
      inviteId: row.id,
      name,
      tokenHash: hashToken(guestToken),
    });
    await record(
      tx,
      {
        billing: deps.config.billing,
        type: "guest",
        id,
        label: name,
        via: "guest",
        ip: request.ip,
      },
      {
        action: "guest.create",
        organizationId: row.organizationId,
        projectId,
        targetType: "guest",
        targetId: id,
        meta: { inviteId: row.id, name },
      },
    );
    return { guest: { id, name, projectId }, token: guestToken };
  });
}
