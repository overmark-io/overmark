import type { HealthResponse } from "@overmark/shared";
import type { EmailPreviewList, NotificationSettings } from "@overmark/shared/notifications";
import type {
  ApiKeySummary,
  AuditPage,
  BrandingResponse,
  InstanceOrganization,
  InstanceSettingsResponse,
  Invite,
  OrganizationMember,
  ProjectMembersResponse,
  WidgetInstall,
} from "@overmark/shared/types";
import { infiniteQueryOptions, queryOptions } from "@tanstack/react-query";
import { api, request } from "../client";
import { keys } from "../keys";

// Queries of the organization, project and instance settings screens (dashboard design §2.3,
// part B). 30 s fresh; each screen's own mutations update or invalidate them.

const STALE = 30_000;

export const orgMembersQuery = (uid: string, orgId: string) =>
  queryOptions({
    enabled: Boolean(uid),
    queryKey: keys.orgMembers(uid, orgId),
    queryFn: ({ signal }) =>
      api<{ members: OrganizationMember[] }>("GET", `/organizations/${orgId}/members`, {
        signal,
      }).then((r) => r.members),
    staleTime: STALE,
  });

export const invitesQuery = (uid: string, scope: "org" | "project", id: string) =>
  queryOptions({
    enabled: Boolean(uid),
    queryKey: keys.invites(uid, scope, id),
    queryFn: ({ signal }) =>
      api<{ invites: Invite[] }>(
        "GET",
        `${scope === "org" ? "/organizations" : "/projects"}/${id}/invites`,
        { signal },
      ).then((r) => r.invites),
    staleTime: STALE,
  });

export const apiKeysQuery = (uid: string, orgId: string) =>
  queryOptions({
    enabled: Boolean(uid),
    queryKey: keys.apiKeys(uid, orgId),
    queryFn: ({ signal }) =>
      api<{ apiKeys: ApiKeySummary[] }>("GET", `/organizations/${orgId}/api-keys`, {
        signal,
      }).then((r) => r.apiKeys),
    staleTime: STALE,
  });

export const brandingQuery = (uid: string, scope: "org" | "project", id: string) =>
  queryOptions({
    enabled: Boolean(uid),
    queryKey: keys.branding(uid, scope, id),
    queryFn: ({ signal }) =>
      api<BrandingResponse>(
        "GET",
        `${scope === "org" ? "/organizations" : "/projects"}/${id}/branding`,
        { signal },
      ),
    staleTime: STALE,
  });

export const auditQuery = (uid: string, scope: "org" | "instance", id: string) =>
  infiniteQueryOptions({
    enabled: Boolean(uid),
    queryKey: keys.audit(uid, scope, id),
    queryFn: ({ signal, pageParam }) =>
      api<AuditPage>("GET", scope === "org" ? `/organizations/${id}/audit` : "/instance/audit", {
        signal,
        query: { cursor: pageParam, limit: 50 },
      }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    staleTime: STALE,
  });

/** Guests per page on project People (members always come complete with page one). */
export const GUEST_PAGE = 50;

/** Members and guests; each page carries the members, guests page by `guestCursor` (review M4). */
export const projectMembersQuery = (uid: string, projectId: string) =>
  infiniteQueryOptions({
    enabled: Boolean(uid),
    queryKey: keys.projectMembers(uid, projectId),
    queryFn: ({ signal, pageParam }) =>
      api<ProjectMembersResponse>("GET", `/projects/${projectId}/members`, {
        signal,
        query: { guestLimit: GUEST_PAGE, guestCursor: pageParam },
      }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.guestsNextCursor ?? undefined,
    staleTime: STALE,
  });

export const installsQuery = (uid: string, projectId: string) =>
  queryOptions({
    enabled: Boolean(uid),
    queryKey: keys.installs(uid, projectId),
    queryFn: ({ signal }) =>
      api<{ installs: WidgetInstall[] }>("GET", `/projects/${projectId}/installs`, {
        signal,
      }).then((r) => r.installs),
    staleTime: STALE,
    refetchOnWindowFocus: true,
  });

export const instanceSettingsQuery = (uid: string) =>
  queryOptions({
    enabled: Boolean(uid),
    queryKey: keys.instanceSettings(uid),
    queryFn: ({ signal }) => api<InstanceSettingsResponse>("GET", "/instance/settings", { signal }),
    staleTime: STALE,
  });

export const instanceOrgsQuery = (uid: string) =>
  queryOptions({
    enabled: Boolean(uid),
    queryKey: keys.instanceOrgs(uid),
    queryFn: ({ signal }) =>
      api<{ organizations: InstanceOrganization[] }>("GET", "/instance/organizations", {
        signal,
      }).then((r) => r.organizations),
    staleTime: STALE,
  });

/**
 * Whether the instance can store screenshots (screenshots design §7.5), for the project
 * settings' note. `/api/health` says so to anyone; `/instance/settings` only to the admin.
 */
export const storageStateQuery = queryOptions({
  queryKey: keys.storageState,
  queryFn: ({ signal }) =>
    request<HealthResponse>("", "GET", "/api/health", { signal, quiet401: true }).then(
      (r) => r.storage,
    ),
  staleTime: 60_000,
  retry: false,
});

/** `GET /me/notifications` (notifications design §3.2). */
export const notificationsQuery = (uid: string) =>
  queryOptions({
    enabled: Boolean(uid),
    queryKey: keys.notifications(uid),
    queryFn: ({ signal }) => api<NotificationSettings>("GET", "/me/notifications", { signal }),
    staleTime: STALE,
  });

/** The email preview list with subjects and sender names for one branding (§7). */
export const emailPreviewsQuery = (uid: string, orgId: string, projectId: string | null) =>
  queryOptions({
    enabled: Boolean(uid),
    queryKey: keys.emailPreviews(uid, orgId, projectId),
    queryFn: ({ signal }) =>
      api<EmailPreviewList>("GET", `/organizations/${orgId}/email-previews`, {
        signal,
        query: { projectId },
      }),
    staleTime: STALE,
  });
