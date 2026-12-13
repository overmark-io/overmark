import { type DbOrTx, schema } from "@overmark/db";
import type { DashboardSession, WidgetSessionSummary } from "@overmark/shared/types";
import { and, desc, eq, gt, isNotNull, ne, sql } from "drizzle-orm";

// A person's own sign-ins (dashboard design SA2). Every statement is scoped by the caller's
// user id in its WHERE clause; there is no permission action because the rows are their own.
// The session `token` column is never selected.

const { project, session, widgetSession } = schema;

export async function listOwn(
  db: DbOrTx,
  userId: string,
  currentSessionId: string | null,
): Promise<{ sessions: DashboardSession[]; widgetSessions: WidgetSessionSummary[] }> {
  const [sessions, widgetSessions] = await Promise.all([
    db
      .select({
        id: session.id,
        createdAt: session.createdAt,
        updatedAt: session.updatedAt,
        expiresAt: session.expiresAt,
        ipAddress: session.ipAddress,
        userAgent: session.userAgent,
      })
      .from(session)
      // Better Auth's timestamps have no time zone and hold UTC (see resolveWidgetToken).
      .where(
        and(eq(session.userId, userId), gt(session.expiresAt, sql`(now() at time zone 'utc')`)),
      )
      .orderBy(desc(session.updatedAt), desc(session.id)),
    db
      .select({
        id: widgetSession.id,
        projectId: project.id,
        projectName: project.name,
        origin: widgetSession.origin,
        createdAt: widgetSession.createdAt,
        lastSeenAt: widgetSession.lastSeenAt,
        expiresAt: widgetSession.expiresAt,
        dashboardSessionId: widgetSession.authSessionId,
      })
      .from(widgetSession)
      .innerJoin(project, eq(project.id, widgetSession.projectId))
      .where(
        and(
          eq(widgetSession.userId, userId),
          isNotNull(widgetSession.tokenHash),
          gt(widgetSession.expiresAt, sql`now()`),
        ),
      )
      .orderBy(desc(widgetSession.lastSeenAt), desc(widgetSession.id)),
  ]);
  return {
    sessions: sessions.map((s) => ({
      id: s.id,
      createdAt: s.createdAt.toISOString(),
      updatedAt: s.updatedAt.toISOString(),
      expiresAt: s.expiresAt.toISOString(),
      ipAddress: s.ipAddress,
      userAgent: s.userAgent,
      current: s.id === currentSessionId,
    })),
    widgetSessions: widgetSessions.map((w) => ({
      id: w.id,
      project: { id: w.projectId, name: w.projectName },
      origin: w.origin,
      createdAt: w.createdAt.toISOString(),
      lastSeenAt: w.lastSeenAt.toISOString(),
      expiresAt: w.expiresAt.toISOString(),
      dashboardSessionId: w.dashboardSessionId,
    })),
  };
}

/**
 * Ends one of the caller's other dashboard sessions; its widget sessions go by cascade. Never
 * the current one (the dashboard signs out through Better Auth for that). False when nothing
 * matched.
 */
export async function revokeOwn(
  db: DbOrTx,
  userId: string,
  sessionId: string,
  currentSessionId: string | null,
): Promise<boolean> {
  const rows = await db
    .delete(session)
    .where(
      and(
        eq(session.id, sessionId),
        eq(session.userId, userId),
        currentSessionId === null ? undefined : ne(session.id, currentSessionId),
      ),
    )
    .returning({ id: session.id });
  return rows.length > 0;
}

/** Ends one of the caller's active widget sessions. False when nothing matched. */
export async function revokeOwnWidget(db: DbOrTx, userId: string, id: string): Promise<boolean> {
  const rows = await db
    .delete(widgetSession)
    .where(
      and(
        eq(widgetSession.id, id),
        eq(widgetSession.userId, userId),
        isNotNull(widgetSession.tokenHash),
      ),
    )
    .returning({ id: widgetSession.id });
  return rows.length > 0;
}
