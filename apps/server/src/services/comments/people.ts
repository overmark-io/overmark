import { type DbOrTx, schema } from "@overmark/db";
import { type Actor, ApiError, COMMENT_LIMITS, can, type Person } from "@overmark/shared";
import { and, eq, sql } from "drizzle-orm";
import { type ProjectRow, projectResource } from "../access";

// Who can be mentioned and assigned (comments design §5.3). One function gives both the
// autocomplete list and the set a write is validated against, so nothing can be mentioned that
// is not listed. Names only, never an email.

const { member, projectGuest, projectMember, user } = schema;

export interface ListPeopleOptions {
  /** Case-insensitive prefix of the name. */
  q?: string;
  /** 1–20, default 20; `null` = no limit (validation of a write). */
  limit?: number | null;
  /** Only these people (validation and response filtering ask about a few, not everyone). */
  only?: readonly { type: "user" | "guest"; id: string }[];
  /** Only users or only guests. */
  type?: "user" | "guest";
}

/** `%`, `_` and `\` taken literally in a LIKE pattern. */
export function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

/**
 * Whether `actor` is a public guest (registered without an invite, §2.4). The flag comes from
 * the guest row read when the actor was resolved, or locked by the write's re-check.
 */
export function isPublicGuest(actor: Actor): boolean {
  return actor.type === "guest" && actor.selfRegistered === true;
}

/**
 * The people `actor` may see and mention on `projectRow`. With `comment.read.all`: users with a
 * project role or an organization role, and the project's unrevoked invited guests. Without it
 * (reporter or invited guest in `own` mode): staff only (project admins and moderators,
 * organization members). A public guest sees nobody. The instance admin appears only where they
 * are a member; the caller is included. Public guests are never listed.
 */
export async function listPeople(
  tx: DbOrTx,
  actor: Actor,
  projectRow: ProjectRow,
  options: ListPeopleOptions = {},
): Promise<Person[]> {
  if (isPublicGuest(actor)) return [];
  if (options.only !== undefined && options.only.length === 0) return [];
  const resource = projectResource(projectRow);
  const everyone = can(actor, "comment.read.all", resource).allowed;
  const limit = options.limit === null ? null : (options.limit ?? COMMENT_LIMITS.peopleLimit);
  const prefix =
    options.q === undefined
      ? sql`true`
      : sql`lower(name) like ${`${escapeLike(options.q.toLowerCase())}%`} escape '\\'`;

  // Users: a project role, or a role in the project's organization. `staff` = project admin,
  // moderator or organization member.
  const projectRoles = everyone
    ? sql`${projectMember.role} in ('admin', 'moderator', 'reporter')`
    : sql`${projectMember.role} in ('admin', 'moderator')`;
  const users = sql`
    select ${user.id} as id, ${user.name} as name, 'user' as type,
      bool_or(staff) as staff
    from (
      select ${projectMember.userId} as user_id, ${projectMember.role} <> 'reporter' as staff
      from ${projectMember}
      where ${projectMember.projectId} = ${projectRow.id} and ${projectRoles}
      union all
      select ${member.userId}, true
      from ${member}
      where ${member.organizationId} = ${projectRow.organizationId}
    ) r
    join ${user} on ${user.id} = r.user_id
    group by ${user.id}, ${user.name}`;
  const guests = everyone
    ? sql`
    union all
    select ${projectGuest.id}, ${projectGuest.name}, 'guest', false
    from ${projectGuest}
    where ${projectGuest.projectId} = ${projectRow.id} and ${projectGuest.revokedAt} is null
      and not ${projectGuest.selfRegistered}`
    : sql``;
  const only =
    options.only === undefined
      ? sql`true`
      : sql`(type, id) in (${sql.join(
          options.only.map((p) => sql`(${p.type}, ${p.id})`),
          sql`, `,
        )})`;
  const rows = await tx.execute<{ id: string; name: string; type: string; staff: boolean }>(sql`
    select id, name, type, staff from (${users}${guests}) people
    where ${prefix} and ${only} and ${options.type === undefined ? sql`true` : sql`type = ${options.type}`}
    order by name, id
    ${limit === null ? sql`` : sql`limit ${limit}`}`);
  return rows.map((r) => ({
    type: r.type as Person["type"],
    id: r.id,
    name: r.name,
    staff: r.staff,
  }));
}

/**
 * Inside the caller's transaction: `userId` must be someone `actor` could list (`listPeople`,
 * users only), exactly as mentions are validated (comments design §5.3, review M1). Staff and
 * API keys see every user with an organization role or a project role; a reporter or invited
 * guest in `own` mode only staff; a public guest nobody. The target's `member` row and then
 * `project_member` row are read `FOR SHARE` first (removal takes them `FOR UPDATE`), so the
 * assignment cannot outlive a removal that commits first and a later removal waits for it.
 * Refused → 400 `validation`, the same whether the id exists, is hidden from the actor or not.
 */
export async function assertAssignable(
  tx: DbOrTx,
  actor: Actor,
  projectRow: ProjectRow,
  userId: string,
): Promise<void> {
  await tx
    .select({ id: member.id })
    .from(member)
    .where(and(eq(member.organizationId, projectRow.organizationId), eq(member.userId, userId)))
    .for("share");
  await tx
    .select({ role: projectMember.role })
    .from(projectMember)
    .where(and(eq(projectMember.projectId, projectRow.id), eq(projectMember.userId, userId)))
    .for("share");
  const listed = await listPeople(tx, actor, projectRow, {
    limit: null,
    only: [{ type: "user", id: userId }],
  });
  if (listed.length === 0) {
    throw new ApiError("validation", "This person cannot be assigned on this project.", {
      issues: [{ path: ["assigneeId"], message: "not assignable" }],
    });
  }
}
