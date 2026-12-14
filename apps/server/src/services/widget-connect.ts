import { type Db, type DbOrTx, newId, schema } from "@overmark/db";
import { ApiError, originAllowed } from "@overmark/shared";
import { and, eq, gt, isNull, lt, sql } from "drizzle-orm";
import { recheck } from "../permissions/recheck";
import { generateToken, hashToken } from "../tokens";
import { projectResource } from "./access";
import { type Caller, record } from "./audit";

// Account sign-in to the widget (widget design §4.6). The connect popup on the instance
// approves a pending row with a one-time code (`omc_`, 60 s); the widget on the approved origin
// redeems the code once for a widget token (`omw_`, 14 days) that works only on that project's
// widget API from that origin, as that user's current role, and only while the dashboard
// session that approved it lives.

const { project, session, user, widgetSession } = schema;

/** How long a connect code may wait for its redemption. */
export const CONNECT_CODE_TTL_MS = 60_000;
/** How long a widget token lasts (open question 3). */
export const WIDGET_SESSION_TTL_MS = 14 * 24 * 60 * 60_000;
/** `widget_session.last_seen_at` is written at most this often. */
const SEEN_INTERVAL = sql`interval '5 minutes'`;

export interface ApproveInput {
  projectId: string;
  /** Exactly `scheme://host[:port]`, already checked by the route. */
  origin: string;
  /** The Better Auth session that approves (the popup's cookie session). */
  authSessionId: string;
  /** The instance's own origins: always allowed as well as the project's domains. */
  ownOrigins: readonly string[];
}

/**
 * Approves a sign-in: in one transaction locks the project row, re-checks `project.read` and
 * the origin against the locked row, drops expired pending rows, stores a pending row and
 * writes the audit entry. Returns the clear code (shown once, only its hash is stored).
 */
export async function approve(db: Db, by: Caller, input: ApproveInput): Promise<string> {
  if (by.type !== "user" || !by.id) throw new ApiError("unauthenticated", "Sign in first.");
  const userId = by.id;
  const code = generateToken("omc_");
  await db.transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(project)
      .where(eq(project.id, input.projectId))
      .for("share");
    if (!row) throw new ApiError("not_found", "No such project.");
    const resource = projectResource(row);
    await recheck(tx, by, "project.read", resource);
    if (!originOk(row.allowedDomains, input.origin, input.ownOrigins)) {
      throw new ApiError("origin_not_allowed", "This site is not allowed for this project.");
    }
    await tx
      .delete(widgetSession)
      .where(and(isNull(widgetSession.tokenHash), lt(widgetSession.codeExpiresAt, sql`now()`)));
    const now = Date.now();
    await tx.insert(widgetSession).values({
      id: newId(),
      userId,
      authSessionId: input.authSessionId,
      projectId: row.id,
      origin: input.origin,
      codeHash: hashToken(code),
      codeExpiresAt: new Date(now + CONNECT_CODE_TTL_MS),
      expiresAt: new Date(now + WIDGET_SESSION_TTL_MS),
    });
    await record(tx, by, {
      action: "widget.connect",
      organizationId: row.organizationId,
      projectId: row.id,
      targetType: "project",
      targetId: row.id,
      meta: { origin: input.origin },
    });
  });
  return code;
}

export function originOk(
  allowedDomains: readonly string[],
  origin: string,
  ownOrigins: readonly string[],
): boolean {
  return ownOrigins.includes(origin) || originAllowed(allowedDomains, origin);
}

/**
 * Redeems a connect code for a widget token. One statement: the code works once, within its
 * 60 s, for its project and origin only. The token's lifetime starts now.
 */
export async function redeem(
  db: DbOrTx,
  input: { code: string; projectId: string; origin: string },
): Promise<{ token: string; id: string }> {
  const token = generateToken("omw_");
  const [row] = await db
    .update(widgetSession)
    .set({
      codeHash: null,
      codeExpiresAt: null,
      tokenHash: hashToken(token),
      lastSeenAt: sql`now()`,
      expiresAt: sql`now() + make_interval(secs => ${WIDGET_SESSION_TTL_MS / 1000})`,
    })
    .where(
      and(
        eq(widgetSession.codeHash, hashToken(input.code)),
        gt(widgetSession.codeExpiresAt, sql`now()`),
        eq(widgetSession.projectId, input.projectId),
        eq(widgetSession.origin, input.origin),
      ),
    )
    .returning({ id: widgetSession.id });
  if (!row) throw new ApiError("unauthenticated", "This sign-in code is not valid any more.");
  return { token, id: row.id };
}

export interface ResolvedWidgetToken {
  enabled: boolean | null;
  verified: boolean | null;
  id: string;
  projectId: string;
  origin: string;
  expiresAt: Date;
  user: { id: string; name: string; email: string; emailVerified: boolean };
}

/**
 * The widget session a token names, if it and the dashboard session that approved it are
 * both still valid; else 401. Touches `last_seen_at` at most every 5 minutes.
 */
export async function resolveWidgetToken(db: DbOrTx, token: string): Promise<ResolvedWidgetToken> {
  const [row] = await db
    .select({
      id: widgetSession.id,
      projectId: widgetSession.projectId,
      origin: widgetSession.origin,
      expiresAt: widgetSession.expiresAt,
      enabled: user.twoFactorEnabled,
      verified: session.twoFactorVerified,
      sessionExpiresAt: session.expiresAt,
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        emailVerified: user.emailVerified,
      },
    })
    .from(widgetSession)
    .innerJoin(session, eq(session.id, widgetSession.authSessionId))
    .innerJoin(user, eq(user.id, widgetSession.userId))
    .where(
      and(eq(widgetSession.tokenHash, hashToken(token)), gt(widgetSession.expiresAt, sql`now()`)),
    );
  // Better Auth's `session.expires_at` has no time zone and holds UTC; compared here in UTC
  // rather than against the database's `now()`, which depends on the server's time zone.
  if (!row || row.sessionExpiresAt.getTime() <= Date.now()) {
    throw new ApiError("unauthenticated", "Invalid or expired widget session.");
  }
  await db
    .update(widgetSession)
    .set({ lastSeenAt: sql`now()` })
    .where(
      and(
        eq(widgetSession.id, row.id),
        lt(widgetSession.lastSeenAt, sql`now() - ${SEEN_INTERVAL}`),
      ),
    );
  return {
    id: row.id,
    projectId: row.projectId,
    origin: row.origin,
    expiresAt: row.expiresAt,
    enabled: row.enabled,
    verified: row.verified,
    user: row.user,
  };
}

/** Ends one widget session (sign-out in the widget). */
export async function end(db: DbOrTx, id: string): Promise<void> {
  await db.delete(widgetSession).where(eq(widgetSession.id, id));
}
