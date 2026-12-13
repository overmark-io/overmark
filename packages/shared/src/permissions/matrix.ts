import type { EffectiveRole } from "./types";

// The permission matrix as data (design §5.3). `can()` reads it; nothing else decides access.

export type Scope = "instance" | "organization" | "project" | "comment";

/**
 * An extra rule on top of the minimum role (design §5.4 step 5):
 * - `orgCreationAnyone`: any signed-in user passes when `resource.orgCreation = "anyone"`.
 * - `reporterVisibilityAll`: a reporter passes when `resource.reporterVisibility = "all"`.
 * - `author`: the actor must also be the comment's author (an extra requirement, not an
 *   alternative; others' comments go through `comment.moderate`).
 */
export type Condition = "orgCreationAnyone" | "reporterVisibilityAll" | "author";

export interface Permission {
  scope: Scope;
  /** The lowest effective role that passes. */
  min: EffectiveRole;
  condition?: Condition;
  /** What an API key needs: a read or a read-write key; null = never for API keys. */
  apiKey: "read" | "write" | null;
  /** Guests are evaluated as reporters on their one project; false = never for guests. */
  guest: boolean;
}

// Which actions write an audit row is decided by the services, which write it in the same
// transaction as the change (design §5.5); the matrix only decides access.

const instance = (): Permission => ({
  scope: "instance",
  min: "instance_admin",
  apiKey: null,
  guest: false,
});
const org = (min: EffectiveRole): Permission => ({
  scope: "organization",
  min,
  apiKey: null,
  guest: false,
});
const project = (
  min: EffectiveRole,
  rest: Partial<Pick<Permission, "apiKey" | "guest" | "condition">> = {},
): Permission => ({
  scope: "project",
  min,
  apiKey: null,
  guest: false,
  ...rest,
});

export const PERMISSIONS = {
  "instance.settings.read": instance(),
  "instance.settings.update": instance(),
  "instance.transfer": instance(),
  "instance.org.list": instance(),
  "instance.audit.read": instance(),
  "org.create": { ...instance(), condition: "orgCreationAnyone" },
  "org.read": org("org_admin"),
  "org.update": org("org_admin"),
  "org.delete": org("org_owner"),
  "org.transfer": org("org_owner"),
  "org.billing": org("org_owner"),
  "org.branding": org("org_admin"),
  "org.member.read": org("org_admin"),
  "org.member.manage": org("org_admin"),
  "org.apikey.manage": org("org_admin"),
  "org.audit.read": org("org_admin"),
  "project.create": org("org_admin"),
  "project.read": project("reporter", { apiKey: "read", guest: true }),
  "project.people.read": project("reporter", { apiKey: "read", guest: true }),
  "project.settings": project("project_admin"),
  "project.share": project("project_admin"),
  "project.delete": project("org_admin"),
  "project.webhooks": project("project_admin"),
  "project.integrations": project("project_admin"),
  "comment.create": project("reporter", { apiKey: "write", guest: true }),
  // All per-person thread state: follow, unfollow, read state, inbox and inbox counts.
  "comment.follow": project("reporter", { guest: true }),
  "comment.read": project("reporter", { apiKey: "read", guest: true }),
  "comment.read.all": project("moderator", {
    apiKey: "read",
    guest: true,
    condition: "reporterVisibilityAll",
  }),
  "comment.manage.own": {
    scope: "comment",
    min: "reporter",
    condition: "author",
    apiKey: null,
    guest: true,
  },
  "comment.moderate": project("moderator", { apiKey: "write" }),
  "attachment.create": project("reporter", { apiKey: "write", guest: true }),
} as const satisfies Record<string, Permission>;

export type Action = keyof typeof PERMISSIONS;

export const ACTIONS = Object.keys(PERMISSIONS) as Action[];
