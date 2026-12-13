import { type Action, PERMISSIONS, type Permission } from "./matrix";
import { effectiveOrgRole, effectiveProjectRole, rank } from "./roles";
import type { Actor, Decision, EffectiveRole, Resource } from "./types";

// The single permission check (design §5.4). Pure and synchronous: the server loads the
// resource's ids from the database and the actor's roles from the session, then asks here.

const deny = (reason: Extract<Decision, { allowed: false }>["reason"]): Decision => ({
  allowed: false,
  reason,
});

/** Which resource types an action of each scope may be asked about. */
const ACCEPTS: Record<Permission["scope"], Resource["type"][]> = {
  instance: ["instance"],
  organization: ["organization"],
  project: ["project", "comment"],
  comment: ["comment"],
};

function resourceOrg(resource: Resource): string | null {
  return resource.type === "instance" ? null : resource.organizationId;
}

function resourceProject(resource: Resource): string | null {
  return resource.type === "project" || resource.type === "comment" ? resource.projectId : null;
}

/**
 * Whether `role` passes `p` on `resource` (step 5). `role` null means a signed-in user without a
 * role in scope, which only `orgCreationAnyone` lets through.
 */
function passes(
  p: Permission,
  role: EffectiveRole | null,
  resource: Resource,
  author: { userId?: string; guestId?: string },
): boolean {
  switch (p.condition) {
    case "orgCreationAnyone":
      if (resource.type === "instance" && resource.orgCreation === "anyone") return true;
      break;
    case "reporterVisibilityAll":
      if (
        role !== null &&
        rank(role) >= rank("reporter") &&
        "reporterVisibility" in resource &&
        resource.reporterVisibility === "all"
      ) {
        return true;
      }
      break;
    case "author": {
      if (role === null || rank(role) < rank(p.min) || resource.type !== "comment") return false;
      const byUser = author.userId !== undefined && resource.authorUserId === author.userId;
      const byGuest = author.guestId !== undefined && resource.authorGuestId === author.guestId;
      return byUser || byGuest;
    }
  }
  return role !== null && rank(role) >= rank(p.min);
}

export function can(actor: Actor, action: Action, resource: Resource): Decision {
  const p: Permission = PERMISSIONS[action];
  if (!ACCEPTS[p.scope].includes(resource.type)) {
    // A programming error (a route asking about the wrong kind of thing), never a user error.
    throw new Error(`can(): ${action} is not asked about a ${resource.type}`);
  }
  const orgId = resourceOrg(resource);
  const projectId = resourceProject(resource);

  switch (actor.type) {
    case "anonymous":
      return deny("unauthenticated");

    case "api_key": {
      if (p.apiKey === null) return deny("forbidden");
      if (orgId === null || orgId !== actor.organizationId) return deny("not_found");
      if (projectId !== null && actor.projectIds !== null && !actor.projectIds.includes(projectId))
        return deny("not_found");
      if (p.apiKey === "write" && actor.readOnly) return deny("read_only");
      return { allowed: true, via: "api_key", role: null };
    }

    case "guest": {
      if (!p.guest) return deny("forbidden");
      if (projectId !== actor.projectId || orgId !== actor.organizationId) return deny("not_found");
      if (!passes(p, "reporter", resource, { guestId: actor.guestId })) return deny("forbidden");
      return { allowed: true, via: "guest", role: "reporter" };
    }

    case "user": {
      let role: EffectiveRole | null = null;
      let fromOrg = false;
      if (orgId !== null) {
        const orgRole = actor.orgRoles[orgId];
        if (orgRole) {
          role = effectiveOrgRole(orgRole);
          fromOrg = true;
        }
      }
      if (projectId !== null) {
        const projectRole = actor.projectRoles[projectId];
        if (projectRole) {
          const r = effectiveProjectRole(projectRole);
          if (role === null || rank(r) > rank(role)) {
            role = r;
            fromOrg = false;
          }
        }
      }
      if (passes(p, role, resource, { userId: actor.userId })) {
        // No role at all only passes `org.create` when anyone may create organizations.
        const via = fromOrg || projectId === null ? "organization" : "project";
        return { allowed: true, via, role };
      }
      if (actor.isInstanceAdmin) return { allowed: true, via: "instance", role: "instance_admin" };
      return deny(role !== null || resource.type === "instance" ? "forbidden" : "not_found");
    }
  }
}

/** Roles that are never handed out by invite or role change, only transferred. */
const NEVER_GRANTED: readonly EffectiveRole[] = ["org_owner", "instance_admin"];

/**
 * Whether the holder of an allowed `decision` may give someone `targetRole` (design §5.4): never
 * above their own rank, never owner or instance admin, never by API keys or guests.
 */
export function canGrant(decision: Decision, targetRole: EffectiveRole): boolean {
  if (!decision.allowed || decision.role === null) return false;
  if (decision.via === "api_key" || decision.via === "guest") return false;
  if (NEVER_GRANTED.includes(targetRole)) return false;
  return rank(targetRole) <= rank(decision.role);
}
