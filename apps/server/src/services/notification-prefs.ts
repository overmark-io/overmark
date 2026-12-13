import { type Db, type DbOrTx, newId, schema } from "@overmark/db";
import {
  ApiError,
  can,
  NOTIFICATION_EVENTS,
  type NotificationEvent,
  type NotificationSettings,
  type NotificationSettingsBody,
} from "@overmark/shared";
import { and, asc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { recheckActor } from "../permissions/recheck";
import { projectResource } from "./access";
import type { Caller } from "./audit";

// Notification preferences (notifications design §3): rows only where a person differs from the
// default (everything on); writing the default deletes the row. Not audited.

const { member, notificationPreference, organization, project, projectMember, user } = schema;

/** At most this many projects are listed in the settings. */
export const MAX_LISTED_PROJECTS = 500;

type PrefRow = typeof notificationPreference.$inferSelect;

/** Projects where `userId` is staff by membership, by organization then project name. */
async function staffProjects(db: DbOrTx, userId: string) {
  return db
    .selectDistinct({
      id: project.id,
      name: project.name,
      organizationName: organization.name,
    })
    .from(project)
    .innerJoin(organization, eq(organization.id, project.organizationId))
    .leftJoin(
      member,
      and(eq(member.organizationId, project.organizationId), eq(member.userId, userId)),
    )
    .leftJoin(
      projectMember,
      and(
        eq(projectMember.projectId, project.id),
        eq(projectMember.userId, userId),
        inArray(projectMember.role, ["admin", "moderator"]),
      ),
    )
    .where(or(sql`${member.id} is not null`, sql`${projectMember.userId} is not null`))
    .orderBy(asc(organization.name), asc(project.name), asc(project.id))
    .limit(MAX_LISTED_PROJECTS);
}

function settingsOf(
  rows: PrefRow[],
  projects: { id: string; name: string; organizationName: string }[],
  email: string,
  emailEnabled: boolean,
): NotificationSettings {
  const global = new Map<string, boolean>();
  const perProject = new Map<string, boolean>();
  let all = true;
  for (const r of rows) {
    if (r.event === "all") all = r.enabled;
    else if (r.projectId === null) global.set(r.event, r.enabled);
    else perProject.set(r.projectId, r.enabled);
  }
  const events = Object.fromEntries(
    NOTIFICATION_EVENTS.map((e) => [e, global.get(e) ?? true]),
  ) as Record<NotificationEvent, boolean>;
  return {
    emailEnabled,
    email,
    all,
    events,
    projects: projects.map((p) => {
      const own = perProject.get(p.id);
      return {
        id: p.id,
        name: p.name,
        organizationName: p.organizationName,
        newComments: own ?? events.new_comment,
        inherited: own === undefined,
      };
    }),
  };
}

export async function getSettings(
  db: DbOrTx,
  userId: string,
  emailEnabled: boolean,
): Promise<NotificationSettings> {
  const [[me], rows, projects] = await Promise.all([
    db.select({ email: user.email }).from(user).where(eq(user.id, userId)),
    db.select().from(notificationPreference).where(eq(notificationPreference.userId, userId)),
    staffProjects(db, userId),
  ]);
  return settingsOf(rows, projects, me?.email ?? "", emailEnabled);
}

/** Sets one switch: the default (true, or null for a project) deletes the row. */
async function setPref(
  tx: DbOrTx,
  userId: string,
  event: "all" | NotificationEvent,
  projectId: string | null,
  enabled: boolean | null,
): Promise<void> {
  const where = and(
    eq(notificationPreference.userId, userId),
    eq(notificationPreference.event, event),
    projectId === null
      ? isNull(notificationPreference.projectId)
      : eq(notificationPreference.projectId, projectId),
  );
  // Global switches default to on; a project row exists whenever it was set (null = inherit).
  const isDefault = projectId === null ? enabled === true : enabled === null;
  if (isDefault) {
    await tx.delete(notificationPreference).where(where);
    return;
  }
  await tx
    .insert(notificationPreference)
    .values({ id: newId(), userId, event, projectId, enabled: enabled as boolean })
    .onConflictDoUpdate({
      target: [
        notificationPreference.userId,
        notificationPreference.event,
        notificationPreference.projectId,
      ],
      set: { enabled: enabled as boolean, updatedAt: new Date() },
    });
}

/**
 * `PUT /me/notifications` (§3.2). One transaction: the user's own row `FOR UPDATE` (serialises a
 * person's writes), then the named projects `FOR SHARE` in id order with `recheckActor` and
 * `comment.moderate` on each; a project the user is not staff on → 400 `validation`.
 */
export async function putSettings(
  db: Db,
  by: Caller,
  body: NotificationSettingsBody,
  emailEnabled: boolean,
): Promise<NotificationSettings> {
  const userId = by.id as string;
  return db.transaction(async (tx) => {
    await tx.execute(sql`select 1 from "user" where id = ${userId} for update`);
    const entries = [...(body.projects ?? [])];
    const ids = [...new Set(entries.map((p) => p.projectId))].sort();
    if (ids.length > 0) {
      const rows = await tx
        .select()
        .from(project)
        .where(inArray(project.id, ids))
        .orderBy(asc(project.id))
        .for("share");
      const found = new Map(rows.map((r) => [r.id, r]));
      const refused: string[] = [];
      for (const id of ids) {
        const row = found.get(id);
        if (!row) {
          refused.push(id);
          continue;
        }
        const resource = projectResource(row);
        const actor = await recheckActor(tx, by, resource);
        // Staff by membership only: the instance admin role does not count here.
        const own = actor.type === "user" ? { ...actor, isInstanceAdmin: false } : actor;
        if (!can(own, "comment.moderate", resource).allowed) refused.push(id);
      }
      if (refused.length > 0) {
        throw new ApiError("validation", "You can only choose projects you work on.", {
          projects: refused,
        });
      }
    }
    if (body.all !== undefined) await setPref(tx, userId, "all", null, body.all);
    for (const [event, enabled] of Object.entries(body.events ?? {})) {
      if (enabled !== undefined) {
        await setPref(tx, userId, event as NotificationEvent, null, enabled);
      }
    }
    for (const entry of entries) {
      await setPref(tx, userId, "new_comment", entry.projectId, entry.newComments);
    }
    return getSettings(tx, userId, emailEnabled);
  });
}

/** Unsubscribe (§3.4): a user's master switch off. Idempotent. */
export async function unsubscribeUser(db: DbOrTx, userId: string): Promise<void> {
  const [exists] = await db.select({ id: user.id }).from(user).where(eq(user.id, userId));
  if (!exists) return;
  await setPref(db, userId, "all", null, false);
}
