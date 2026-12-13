import {
  type Action,
  type Actor,
  can,
  canGrant,
  effectiveProjectRole,
  PROJECT_ROLES,
  type Resource,
} from "@overmark/shared";
import type { OrgCan, ProjectCan } from "@overmark/shared/types";

// Capability booleans for the dashboard (dashboard design SA1, SA4). Each one is `can()` on the
// actor the request already resolved: they only decide which controls the dashboard shows; every
// action is still authorized by its own route, inside its transaction.

const allowed = (actor: Actor, action: Action, resource: Resource) =>
  can(actor, action, resource).allowed;

export function orgCan(actor: Actor, organizationId: string): OrgCan {
  const r: Resource = { type: "organization", organizationId };
  return {
    update: allowed(actor, "org.update", r),
    delete: allowed(actor, "org.delete", r),
    transfer: allowed(actor, "org.transfer", r),
    branding: allowed(actor, "org.branding", r),
    members: allowed(actor, "org.member.manage", r),
    apiKeys: allowed(actor, "org.apikey.manage", r),
    audit: allowed(actor, "org.audit.read", r),
    createProject: allowed(actor, "project.create", r),
  };
}

/** `resource` is the project's own (`projectResource`), with its reporter visibility. */
export function projectCan(actor: Actor, resource: Resource & { type: "project" }): ProjectCan {
  const share = can(actor, "project.share", resource);
  return {
    settings: allowed(actor, "project.settings", resource),
    share: share.allowed,
    delete: allowed(actor, "project.delete", resource),
    branding: allowed(actor, "org.branding", {
      type: "organization",
      organizationId: resource.organizationId,
    }),
    comment: allowed(actor, "comment.create", resource),
    moderate: allowed(actor, "comment.moderate", resource),
    seeAll: allowed(actor, "comment.read.all", resource),
    webhooks: allowed(actor, "project.webhooks", resource),
    // The rule `invites.create` and `project-members.updateRole` enforce.
    grantRoles: share.allowed
      ? PROJECT_ROLES.filter((role) => canGrant(share, effectiveProjectRole(role)))
      : [],
  };
}
