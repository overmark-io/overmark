import type { EffectiveRole, OrgRole, ProjectRole } from "./types";

export const ORG_ROLES = ["owner", "admin"] as const satisfies readonly OrgRole[];
export const PROJECT_ROLES = [
  "admin",
  "moderator",
  "reporter",
] as const satisfies readonly ProjectRole[];

/** A higher rank includes everything below it within its scope (design §5.1). */
export const ROLE_RANK = {
  instance_admin: 60,
  org_owner: 50,
  org_admin: 40,
  project_admin: 30,
  moderator: 20,
  reporter: 10,
} as const satisfies Record<EffectiveRole, number>;

export function rank(role: EffectiveRole): number {
  return ROLE_RANK[role];
}

export function effectiveOrgRole(role: OrgRole): EffectiveRole {
  return role === "owner" ? "org_owner" : "org_admin";
}

export function effectiveProjectRole(role: ProjectRole): EffectiveRole {
  return role === "admin" ? "project_admin" : role;
}

export function isOrgRole(value: string): value is OrgRole {
  return (ORG_ROLES as readonly string[]).includes(value);
}

export function isProjectRole(value: string): value is ProjectRole {
  return (PROJECT_ROLES as readonly string[]).includes(value);
}
