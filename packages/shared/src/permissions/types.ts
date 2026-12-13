// Actors, resources and decisions of the permission check (design §5.2); `can()` is in can.ts.

export type OrgRole = "owner" | "admin";
export type ProjectRole = "admin" | "moderator" | "reporter";
export type EffectiveRole =
  | "instance_admin"
  | "org_owner"
  | "org_admin"
  | "project_admin"
  | "moderator"
  | "reporter";
export type Via = "instance" | "organization" | "project" | "api_key" | "guest" | "system";

export type Actor =
  | { type: "anonymous" }
  | {
      type: "user";
      userId: string;
      isInstanceAdmin: boolean;
      /** organizationId → role */
      orgRoles: Record<string, OrgRole>;
      /** projectId → role */
      projectRoles: Record<string, ProjectRole>;
    }
  | {
      type: "api_key";
      keyId: string;
      organizationId: string;
      projectIds: string[] | null;
      readOnly: boolean;
    }
  | {
      type: "guest";
      guestId: string;
      projectId: string;
      organizationId: string;
      userId: string | null;
      /**
       * A public guest (registered without an invite, comments design §2.4): mentions and
       * assigns nobody. Set by whoever read the guest row.
       */
      selfRegistered?: true;
    };

export type Resource =
  | { type: "instance"; orgCreation: "anyone" | "instance_admin" }
  | { type: "organization"; organizationId: string }
  | {
      type: "project";
      organizationId: string;
      projectId: string;
      reporterVisibility: "all" | "own";
    }
  | {
      type: "comment";
      organizationId: string;
      projectId: string;
      reporterVisibility: "all" | "own";
      authorUserId: string | null;
      authorGuestId: string | null;
    };

export type Decision =
  | { allowed: true; via: Via; role: EffectiveRole | null }
  | { allowed: false; reason: "unauthenticated" | "forbidden" | "read_only" | "not_found" };
