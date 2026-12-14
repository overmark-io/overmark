import { type DbOrTx, schema } from "@overmark/db";
import {
  type Actor,
  ApiError,
  isOrgRole,
  isProjectRole,
  type OrgRole,
  type ProjectRole,
  parseProjectSettings,
} from "@overmark/shared";
import { and, eq, isNull, lt, sql } from "drizzle-orm";
import { parseApiKeyMetadata } from "../services/api-keys";
import { getAdminId } from "../services/instance";
import { resolveWidgetToken } from "../services/widget-connect";
import { hashToken } from "../tokens";
import type { Auth } from "./auth";
import { requireFactor } from "./factor";
import { API_KEY_PREFIX } from "./plugins";

const { member, project, projectGuest, projectMember } = schema;

/** `project_guest.last_seen_at` is written at most this often. */
const GUEST_SEEN_INTERVAL = sql`interval '5 minutes'`;

export const GUEST_TOKEN_PREFIX = "omg_";

export const WIDGET_TOKEN_PREFIX = "omw_";

/** `widget`: a widget token (`omw_…`, widget design §4.6), accepted only on the widget API. */
export type AuthMethod = "cookie" | "bearer" | "api_key" | "guest" | "widget" | "none";

export interface ResolvedActor {
  actor: Actor;
  /** How the request authenticated; the CSRF rule applies to `cookie` only (design §8.4). */
  authMethod: AuthMethod;
  /** The signed-in user, for session actors. */
  user: { id: string; name: string; email: string; emailVerified: boolean } | null;
  /** Email, key name or guest name: the audit log's `actor_label`. */
  label: string | null;
  /** When the session was created (session actors only); for "fresh session" checks. */
  sessionCreatedAt: Date | null;
  /** The Better Auth session's id (session actors only), so `/me/sessions` can mark it. */
  sessionId?: string | null;
  /** Set for a widget token: the one project and origin it works for. */
  widgetSession?: { id: string; projectId: string; origin: string; expiresAt: Date };
}

const ANONYMOUS: ResolvedActor = {
  actor: { type: "anonymous" },
  authMethod: "none",
  user: null,
  label: null,
  sessionCreatedAt: null,
};

function bearerToken(headers: Headers): string | null {
  const header = headers.get("authorization");
  if (header?.slice(0, 7).toLowerCase() !== "bearer ") return null;
  return header.slice(7).trim() || null;
}

/**
 * Turns a request's credentials into an actor (design §5.2), first match wins:
 * API key (`Bearer omk_…` or `x-api-key`), guest token (`Bearer omg_…`), widget token
 * (`Bearer omw_…`, only with `options.widget`, else 401), Better Auth session (cookie or signed
 * bearer), else anonymous. Bad API keys, guest and widget tokens throw; a bad session is simply
 * anonymous.
 */
export async function resolveActor(
  deps: { auth: Auth; db: DbOrTx; config: { cloud: boolean } },
  headers: Headers,
  options: { widget?: true } = {},
): Promise<ResolvedActor> {
  const bearer = bearerToken(headers);
  const apiKey =
    headers.get("x-api-key")?.trim() || (bearer?.startsWith(API_KEY_PREFIX) ? bearer : null);
  if (apiKey) return resolveApiKey(deps.auth, apiKey);

  if (bearer?.startsWith(GUEST_TOKEN_PREFIX)) return resolveGuest(deps.db, bearer);

  if (bearer?.startsWith(WIDGET_TOKEN_PREFIX)) {
    if (!options.widget) {
      throw new ApiError("unauthenticated", "This token only works in the widget.");
    }
    const ws = await resolveWidgetToken(deps.db, bearer);
    const resolved = await userActor(deps.db, ws.user);
    if (deps.config.cloud && resolved.actor.type === "user")
      requireFactor(resolved.actor.isInstanceAdmin, ws.enabled, ws.verified);
    return {
      ...resolved,
      authMethod: "widget",
      widgetSession: {
        id: ws.id,
        projectId: ws.projectId,
        origin: ws.origin,
        expiresAt: ws.expiresAt,
      },
    };
  }

  // A bearer token counts only when it is a valid signed session token; otherwise the cookie
  // (if any) is used. Each is checked without the other, so `authMethod` says which one
  // actually authenticated (the CSRF rule depends on it).
  let session = null;
  let authMethod: AuthMethod = "cookie";
  if (bearer) {
    session = await deps.auth.api.getSession({ headers: without(headers, "cookie") });
    authMethod = "bearer";
  }
  if (!session && headers.has("cookie")) {
    session = await deps.auth.api.getSession({ headers: without(headers, "authorization") });
    authMethod = "cookie";
  }
  if (!session) return ANONYMOUS;
  const resolved = await userActor(deps.db, session.user);
  if (deps.config.cloud && resolved.actor.type === "user")
    requireFactor(
      resolved.actor.isInstanceAdmin,
      "twoFactorEnabled" in session.user && session.user.twoFactorEnabled,
      "twoFactorVerified" in session.session && session.session.twoFactorVerified,
    );
  return {
    ...resolved,
    authMethod,
    sessionCreatedAt: new Date(session.session.createdAt),
    sessionId: session.session.id,
  };
}

type UserRow = { id: string; name: string; email: string; emailVerified: boolean };

/**
 * A user actor with memberships read fresh, so a removed or demoted person loses access at
 * once. Shared by session and widget-token requests.
 */
export async function userActor(db: DbOrTx, user: UserRow): Promise<ResolvedActor> {
  const [memberships, projectMemberships, adminId] = await Promise.all([
    db
      .select({ organizationId: member.organizationId, role: member.role })
      .from(member)
      .where(eq(member.userId, user.id)),
    db
      .select({ projectId: projectMember.projectId, role: projectMember.role })
      .from(projectMember)
      .where(eq(projectMember.userId, user.id)),
    getAdminId(db),
  ]);
  const orgRoles: Record<string, OrgRole> = {};
  for (const m of memberships) if (isOrgRole(m.role)) orgRoles[m.organizationId] = m.role;
  const projectRoles: Record<string, ProjectRole> = {};
  for (const p of projectMemberships) if (isProjectRole(p.role)) projectRoles[p.projectId] = p.role;
  return {
    actor: {
      type: "user",
      userId: user.id,
      isInstanceAdmin: adminId === user.id,
      orgRoles,
      projectRoles,
    },
    authMethod: "bearer",
    user: { id: user.id, name: user.name, email: user.email, emailVerified: user.emailVerified },
    label: user.email,
    sessionCreatedAt: null,
  };
}

function without(headers: Headers, name: string): Headers {
  const copy = new Headers(headers);
  copy.delete(name);
  return copy;
}

async function resolveApiKey(auth: Auth, key: string): Promise<ResolvedActor> {
  const result = await auth.api.verifyApiKey({ body: { key } });
  if (!result.valid || !result.key) {
    const error = result.error as { code?: string; details?: { tryAgainIn?: number } } | null;
    if (error?.code === "RATE_LIMITED") {
      const retryAfter = Math.max(1, Math.ceil((error.details?.tryAgainIn ?? 1000) / 1000));
      throw new ApiError("rate_limited", "Too many requests with this API key.", { retryAfter });
    }
    throw new ApiError("invalid_api_key", "Invalid, expired or deleted API key.");
  }
  const meta = parseApiKeyMetadata(result.key.metadata);
  return {
    actor: {
      type: "api_key",
      keyId: result.key.id,
      organizationId: result.key.referenceId,
      projectIds: meta.projectIds,
      readOnly: meta.readOnly,
    },
    authMethod: "api_key",
    user: null,
    label: result.key.name ?? result.key.start ?? result.key.id,
    sessionCreatedAt: null,
  };
}

/**
 * Comments design §2.4: a public guest's token works only while its project lets anyone
 * comment. Switching the project to invited-only shuts every public guest out at once;
 * switching back restores them.
 */
export function publicGuestAdmitted(selfRegistered: boolean, projectSettings: unknown): boolean {
  return !selfRegistered || parseProjectSettings(projectSettings).access.whoCanComment === "anyone";
}

/**
 * A guest's actor by id, without a token (notifications design §2.3: the digest builder rebuilds
 * the recipient's access at send time). Null when the guest is revoked or, as a public guest,
 * no longer admitted. Does not touch `last_seen_at`.
 */
export async function guestActorById(db: DbOrTx, guestId: string): Promise<ResolvedActor | null> {
  const [guest] = await db
    .select({
      id: projectGuest.id,
      name: projectGuest.name,
      projectId: projectGuest.projectId,
      organizationId: project.organizationId,
      userId: projectGuest.userId,
      selfRegistered: projectGuest.selfRegistered,
      settings: project.settings,
    })
    .from(projectGuest)
    .innerJoin(project, eq(project.id, projectGuest.projectId))
    .where(and(eq(projectGuest.id, guestId), isNull(projectGuest.revokedAt)));
  if (!guest || !publicGuestAdmitted(guest.selfRegistered, guest.settings)) return null;
  return {
    actor: {
      type: "guest",
      guestId: guest.id,
      projectId: guest.projectId,
      organizationId: guest.organizationId,
      userId: guest.userId,
      ...(guest.selfRegistered ? { selfRegistered: true as const } : {}),
    },
    authMethod: "guest",
    user: null,
    label: guest.name,
    sessionCreatedAt: null,
  };
}

/** A name-only guest: one project, reporter level, revocable (design §6.5). */
async function resolveGuest(db: DbOrTx, token: string): Promise<ResolvedActor> {
  const [guest] = await db
    .select({
      id: projectGuest.id,
      name: projectGuest.name,
      projectId: projectGuest.projectId,
      organizationId: project.organizationId,
      userId: projectGuest.userId,
      selfRegistered: projectGuest.selfRegistered,
      settings: project.settings,
    })
    .from(projectGuest)
    .innerJoin(project, eq(project.id, projectGuest.projectId))
    .where(and(eq(projectGuest.tokenHash, hashToken(token)), isNull(projectGuest.revokedAt)));
  if (!guest || !publicGuestAdmitted(guest.selfRegistered, guest.settings)) {
    throw new ApiError("unauthenticated", "Invalid or revoked guest token.");
  }
  await db
    .update(projectGuest)
    .set({ lastSeenAt: sql`now()` })
    .where(
      and(
        eq(projectGuest.id, guest.id),
        lt(projectGuest.lastSeenAt, sql`now() - ${GUEST_SEEN_INTERVAL}`),
      ),
    );
  return {
    actor: {
      type: "guest",
      guestId: guest.id,
      projectId: guest.projectId,
      organizationId: guest.organizationId,
      userId: guest.userId,
      ...(guest.selfRegistered ? { selfRegistered: true as const } : {}),
    },
    authMethod: "guest",
    user: null,
    label: guest.name,
    sessionCreatedAt: null,
  };
}
