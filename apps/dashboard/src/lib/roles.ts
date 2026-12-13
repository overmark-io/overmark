import type { OrgRole, ProjectRole } from "@overmark/shared/types";

// Role words and their one-line explanations (dashboard design §5.3). Display text only: the
// dashboard never decides anything from a role name (capabilities do that). This is the one
// file allowed to spell the role names out (the safety scan checks).

export interface RoleWord {
  word: string;
  explanation: string;
}

export const ROLE_WORDS = {
  owner: {
    word: "Owner",
    explanation: "Everything, including deleting the organization and transferring it.",
  },
  orgAdmin: { word: "Admin", explanation: "Everything in the organization and all its projects." },
  projectAdmin: {
    word: "Project admin",
    explanation: "Everything on this project: settings, people and comments.",
  },
  moderator: {
    word: "Moderator",
    explanation: "Works the comments: status, assignment, editing and deleting.",
  },
  reporter: { word: "Reporter", explanation: "Comments, replies and follows threads." },
  guest: { word: "Guest", explanation: "Comments on the site by name only, without an account." },
  instanceAdmin: {
    word: "Instance admin",
    explanation: "Manages sign-up, organizations and email for everyone on this server.",
  },
} satisfies Record<string, RoleWord>;

export function orgRoleWord(role: OrgRole | null): RoleWord | null {
  if (role === "owner") return ROLE_WORDS.owner;
  if (role === "admin") return ROLE_WORDS.orgAdmin;
  return null;
}

export function projectRoleWord(role: ProjectRole): RoleWord {
  if (role === "admin") return ROLE_WORDS.projectAdmin;
  if (role === "moderator") return ROLE_WORDS.moderator;
  return ROLE_WORDS.reporter;
}

/** The invite page's role word (§5.1): an organization invite always makes an admin. */
export function inviteRoleWord(scope: "organization" | "project", role: ProjectRole): RoleWord {
  if (scope === "organization") {
    return { word: "organization admin", explanation: ROLE_WORDS.orgAdmin.explanation };
  }
  const w = projectRoleWord(role);
  return { word: w.word.toLowerCase(), explanation: w.explanation };
}

/**
 * Facts about a listed row, not about the caller (§5.3): the owner's row has no "Remove"
 * (the server answers `owner_required`), and transfer goes to an organization admin.
 */
export const isOwnerRow = (role: OrgRole) => role === "owner";
export const isAdminRow = (role: OrgRole) => role === "admin";

/** The role a site link for guests and new project invites start with (§5.4). */
export const DEFAULT_PROJECT_INVITE_ROLE: ProjectRole = "reporter";
/** Organization invites carry only admin (S2 §6.2). */
export const ORG_INVITE_ROLE: ProjectRole = "admin";
