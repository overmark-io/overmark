// Response shapes of /api/v1 shared by the server and the dashboard (dashboard design §2.4).
// Types only: this module emits no code, so importing it never pulls zod into a bundle.

import type {
  Comment,
  CommentCounts,
  CommentDetail,
  CommentStatus,
  ConsoleEntry,
  InboxCounts,
  InboxList,
  MetadataValue,
  Person,
  PrincipalRef,
  Reply,
  Screenshot,
  Upload,
} from "./comments";
import type {
  Action,
  Actor,
  Decision,
  EffectiveRole,
  OrgRole,
  ProjectRole,
  Resource,
  Via,
} from "./permissions";
import type { ProjectSettings } from "./project-settings";

export type {
  WebhookDelivery,
  WebhookDeliveryDetail,
  WebhookDeliveryPage,
  WebhookDeliveryStatus,
  WebhookDisabledReason,
  WebhookEndpoint,
  WebhookEvent,
  WebhookEventType,
  WebhookList,
  WebhookWithSecret,
} from "./webhooks";

export type {
  Action,
  Actor,
  Comment,
  CommentCounts,
  CommentDetail,
  CommentStatus,
  ConsoleEntry,
  Decision,
  EffectiveRole,
  InboxCounts,
  InboxList,
  MetadataValue,
  OrgRole,
  Person,
  PrincipalRef,
  ProjectRole,
  ProjectSettings,
  Reply,
  Resource,
  Screenshot,
  Upload,
  Via,
};

/** `GET /instance`: public, before sign-in. */
export interface InstanceInfo {
  billing?: boolean;
  legal?: { terms: string | null; privacy: string | null };
  version: string;
  cloud: boolean;
  emailEnabled: boolean;
  signup: "open" | "invite";
  setupRequired: boolean;
}

/** What the caller may do in an organization (dashboard design SA1). */
export interface OrgCan {
  update: boolean;
  delete: boolean;
  transfer: boolean;
  branding: boolean;
  /** `org.member.manage`: invite, remove, and the members list. */
  members: boolean;
  apiKeys: boolean;
  audit: boolean;
  createProject: boolean;
}

/** What the caller may do on a project (dashboard design SA4). */
export interface ProjectCan {
  settings: boolean;
  /** People, invites, guests. */
  share: boolean;
  delete: boolean;
  /** `org.branding` on the project's organization. */
  branding: boolean;
  comment: boolean;
  moderate: boolean;
  seeAll: boolean;
  /** Project roles the caller may hand out; [] without `project.share`. */
  grantRoles: ProjectRole[];
  /** `project.webhooks`: the Integrations tab (MCP and webhooks design §3.6). */
  webhooks: boolean;
}

export interface MeUser {
  twoFactorEnabled?: boolean;
  id: string;
  name: string;
  email: string;
  emailVerified: boolean;
  /** Whether the account has a password (a `credential` account row). */
  hasPassword: boolean;
}

/** `GET /me`. */
export interface MeResponse {
  actor: Actor;
  user: MeUser | null;
  isInstanceAdmin: boolean;
  can: { createOrganization: boolean };
  /** Memberships for a user; for an API key its one organization, with `role` and `can` null. */
  organizations: {
    id: string;
    name: string;
    slug: string;
    role: OrgRole | null;
    can: OrgCan | null;
  }[];
  /** Direct project memberships; for a guest its one project as reporter. */
  projects: {
    id: string;
    organizationId: string;
    organizationName: string;
    name: string;
    role: ProjectRole;
  }[];
}

export interface Organization {
  id: string;
  name: string;
  slug: string;
  createdAt: string;
}

/** `GET /organizations/:orgId`. */
export interface OrganizationResponse {
  organization: Organization;
  role: OrgRole | null;
  /** Whether the caller reads it as a member or as the instance admin. */
  via: "organization" | "instance";
  can: OrgCan;
}

export interface Project {
  id: string;
  organizationId: string;
  name: string;
  publicKey: string;
  allowedDomains: string[];
  /** Fully resolved with defaults. */
  settings: ProjectSettings;
  createdAt: string;
  updatedAt: string;
}

/** A row of `GET /projects`. */
export interface ProjectListItem extends Project {
  role: EffectiveRole | null;
  can: ProjectCan;
}

/** `GET /projects/:projectId` and `PATCH`. */
export interface ProjectResponse {
  project: Project;
  role: EffectiveRole | null;
  via: Via;
  can: ProjectCan;
}

export type InviteScope = "organization" | "project";
export type InviteStatus = "pending" | "used" | "expired" | "revoked";

export interface Invite {
  id: string;
  scope: InviteScope;
  organizationId: string;
  projectId: string | null;
  role: ProjectRole;
  type: "email" | "link";
  email: string | null;
  expiresAt: string;
  maxUses: number | null;
  uses: number;
  revokedAt: string | null;
  invitedBy: { id: string; name: string } | null;
  createdAt: string;
  status: InviteStatus;
}

/** `POST /invites/lookup`. */
export interface InviteLookup {
  invite: {
    scope: InviteScope;
    role: ProjectRole;
    type: "email" | "link";
    email: string | null;
    expiresAt: string;
    organization: { name: string };
    project: { id: string; name: string } | null;
    invitedBy: { name: string } | null;
  };
  branding: { brandName: string; color: string; logoUrl: string | null };
  guestAllowed: boolean;
  accountExists: boolean | null;
  /**
   * Accepting with a name creates the account and signs in (dashboard design SA3): an email
   * invite that went out by email, for an address without an account.
   */
  newAccountByName: boolean;
}

/** `POST /invites/accept`. */
export interface InviteAcceptResponse {
  membership: {
    scope: InviteScope;
    organizationId: string;
    projectId: string | null;
    role: ProjectRole;
  };
  alreadyMember: boolean;
  session?: { token: string };
}

export interface OrganizationMember {
  userId: string;
  name: string;
  email: string;
  role: OrgRole;
  createdAt: string;
}

export interface ProjectMember {
  userId: string;
  name: string;
  email: string;
  role: ProjectRole;
  createdAt: string;
}

export interface ProjectGuestSummary {
  id: string;
  name: string;
  createdAt: string;
  lastSeenAt: string;
}

export interface ApiKeySummary {
  id: string;
  name: string;
  /** First characters of the key, prefix included, to recognise it. Never the key. */
  start: string | null;
  projectIds: string[] | null;
  readOnly: boolean;
  createdBy: string | null;
  createdAt: string;
  lastUsedAt: string | null;
  expiresAt: string | null;
}

export interface AuditEntry {
  id: string;
  createdAt: string;
  actorType: "user" | "api_key" | "guest" | "system";
  actorId: string | null;
  actorLabel: string;
  via: Via;
  organizationId: string | null;
  projectId: string | null;
  action: string;
  targetType: string | null;
  targetId: string | null;
  meta: Record<string, unknown>;
  ip: string | null;
}

/** A dashboard sign-in of the caller (dashboard design SA2). Never carries the token. */
export interface DashboardSession {
  id: string;
  createdAt: string;
  updatedAt: string;
  expiresAt: string;
  ipAddress: string | null;
  userAgent: string | null;
  current: boolean;
}

/** A widget sign-in of the caller on a site (dashboard design SA2). */
export interface WidgetSessionSummary {
  id: string;
  project: { id: string; name: string };
  origin: string;
  createdAt: string;
  lastSeenAt: string;
  expiresAt: string;
  dashboardSessionId: string;
}

/** `GET /me/sessions`. */
export interface MeSessionsResponse {
  sessions: DashboardSession[];
  widgetSessions: WidgetSessionSummary[];
}

/** A row of `GET /projects/:projectId/installs` (dashboard design SA7). */
export interface WidgetInstall {
  /** An origin that passed the project's domain check when it loaded the widget. */
  origin: string;
  firstSeenAt: string;
  lastSeenAt: string;
  /** Whether the project's allowed domains allow it now. */
  allowed: boolean;
}

/** A row of `GET /projects/:projectId/members` (dashboard design SA5). */
export interface ProjectMemberRow extends ProjectMember {
  /** The caller may change this person's role or remove them (not the caller's own row). */
  manageable: boolean;
}

/** `GET /projects/:projectId/members`. */
export interface ProjectMembersResponse {
  /** Every person with a role on the project (never paged). */
  members: ProjectMemberRow[];
  /** One page of guests, newest `lastSeenAt` first (`guestLimit`, default 50). */
  guests: ProjectGuestSummary[];
  /** Pass as `guestCursor` for the next page of guests; null at the end. */
  guestsNextCursor: string | null;
}

/** What a removal from an organization took back (`DELETE /organizations/:id/members/:userId`). */
export interface OrgMemberRemoval {
  projectRolesRemoved: number;
  invitesRevoked: number;
  apiKeysCreated: number;
  threadsUnassigned: number;
  joinedThroughInvites: number;
  guestsCreated: number;
}

/** What a removal from a project took back (`DELETE /projects/:id/members/:userId`). */
export interface ProjectMemberRemoval {
  invitesRevoked: number;
  threadsUnassigned: number;
  joinedThroughInvites: number;
  guestsCreated: number;
}

/** `POST /organizations/:orgId/invites` and the project's. The link is shown once. */
export interface CreatedInviteResponse {
  invite: Invite;
  link: string | null;
  emailed: boolean;
}

/** `GET`/`PUT` branding. Null fields inherit. */
export interface BrandingResponse {
  branding: {
    brandName: string | null;
    color: string | null;
    logoUrl: string | null;
    /** This row's own logo (notifications design §6.2); null = none here (inherits). */
    logo: BrandingLogo | null;
  };
  resolved: { brandName: string; color: string; logoUrl: string | null };
}

/** A stored logo's facts, for the dashboard's "PNG · 640 × 128 · 24 KB". */
export interface BrandingLogo {
  width: number;
  height: number;
  size: number;
  contentType: "image/png" | "image/jpeg" | "image/webp";
}

export interface AuditPage {
  items: AuditEntry[];
  nextCursor: string | null;
}

export interface InstanceSettings {
  signup: "open" | "invite";
  orgCreation: "anyone" | "instance_admin";
}

/** `GET /instance/settings`. */
export interface InstanceSettingsResponse {
  settings: InstanceSettings;
  admin: { id: string; name: string; email: string } | null;
  status: {
    email: { enabled: boolean; host: string | null; from: string | null };
    storage: StorageStatus;
  };
}

/** File storage as the instance status shows it (screenshots design §1.6). Never credentials. */
export interface StorageStatus {
  driver: "local" | "s3" | "off";
  state: "ok" | "error" | "off";
  /** Local: the folder. S3: "<bucket> at <endpoint host>". */
  location: string | null;
  checkedAt: string | null;
  /** A safe one-line reason, never a URL with a signature. */
  error: string | null;
  /** Attached screenshots only (pending uploads are not counted). */
  usage: { files: number; bytes: number };
}

/** A row of `GET /instance/organizations`. */
export type Plan = "trial" | "studio" | "agency" | "free";
export interface AccessInfo {
  access: "full" | "read_only";
  reason: "trial_ended" | "past_due" | "no_plan" | "suspended" | "canceled" | null;
  status: "trialing" | "active" | "past_due" | "ended";
  trialEndsAt: string | null;
  currentPeriodEnd: string | null;
  overrideUntil: string | null;
}
export interface BannerInfo extends AccessInfo {
  owner: string;
  pastDueAt: string | null;
  cancelAtPeriodEnd: boolean;
  projects: { used: number; max: number | null } | null;
}
export interface BillingInfo extends AccessInfo {
  plan: Plan;
  interval: "month" | "year" | null;
  subscribedPlan: "studio" | "agency" | null;
  cancelAtPeriodEnd: boolean;
  pastDueAt: string | null;
  endedAt: string | null;
  payer: { name: string; id: string } | null;
  canManage: boolean;
  canOpenPortal: boolean;
  usage: Record<"projects" | "storageBytes", { used: number; max: number | null }>;
}
export interface InstanceOrganization extends Organization {
  billing?: AccessInfo & {
    plan: Plan;
    storageBytes: number;
    payer: string | null;
    deleteAfter: string | null;
    canExtend: boolean;
  };
  memberCount: number;
  projectCount: number;
}

/** `POST /instance/users/lookup` (dashboard design SA6). */
export interface InstanceUserLookup {
  user: { id: string; name: string; email: string; emailVerified: boolean };
}

/** `POST /instance/transfer`. */
export interface InstanceTransferResult {
  admin: { id: string; name: string; email: string };
  invitesRevoked: number;
  apiKeysCreated: number;
  joinedThroughInvites: number;
  guestsCreated: number;
}

// Part C: comments and the inbox (dashboard design §6, §7).

/** `GET /projects/:id/comments` and `GET /inbox`: newest first, cursor paging. */
export interface CommentPage {
  items: Comment[];
  nextCursor: string | null;
}

/** `GET /comments/:id`. */
export interface ThreadResponse {
  comment: CommentDetail;
  replies: Reply[];
}

/** `POST /comments/:id/replies`. */
export interface ReplyCreated {
  reply: Reply;
  comment: Comment;
}

/** `POST /comments/:id/read`. */
export interface MarkReadResponse {
  unread: boolean;
  lastReadAt: string;
}
