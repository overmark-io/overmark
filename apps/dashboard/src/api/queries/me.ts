import type {
  InboxCounts,
  InstanceInfo,
  MeResponse,
  MeSessionsResponse,
  OrganizationResponse,
  ProjectListItem,
  ProjectResponse,
} from "@overmark/shared/types";
import { queryOptions, useQuery } from "@tanstack/react-query";
import { api, isFailure } from "../client";
import { keys } from "../keys";

// Queries of the shell and the account screens (dashboard design §2.3).

export const instanceQuery = queryOptions({
  queryKey: keys.instance,
  queryFn: ({ signal }) => api<InstanceInfo>("GET", "/instance", { signal }),
  staleTime: 5 * 60_000,
});

/**
 * `/me`, or null when signed out (401 is an answer here, not an error). Better Auth's
 * `get-session` is not used to ask first: it hands the session token to page script (§2.7).
 */
export const meQuery = queryOptions({
  queryKey: keys.me,
  queryFn: async ({ signal }): Promise<MeResponse | null> => {
    try {
      return await api<MeResponse>("GET", "/me", { signal, quiet401: true });
    } catch (error) {
      if (isFailure(error) && (error.status === 401 || error.code === "two_factor_required"))
        return null;
      throw error;
    }
  },
  staleTime: 30_000,
  refetchOnWindowFocus: true,
});

export const useInstance = () => useQuery(instanceQuery);
export const useMe = () => useQuery(meQuery);

export type SignedInMe = MeResponse & { user: NonNullable<MeResponse["user"]> };

/**
 * A `/me` with no access at all. While a sign-out (or a 401) is clearing the session, screens
 * still mounted for one more render read this instead of the previous person's data; the
 * signed-in layout renders nothing at that moment and the router is already leaving.
 */
const NOBODY: SignedInMe = {
  actor: { type: "anonymous" },
  user: { id: "", name: "", email: "", emailVerified: false, hasPassword: false },
  isInstanceAdmin: false,
  can: { createOrganization: false },
  organizations: [],
  projects: [],
};

/** The signed-in person's `/me`, for screens inside the signed-in layout. */
export function useSignedInMe(): SignedInMe {
  const { data } = useMe();
  return data?.user ? (data as SignedInMe) : NOBODY;
}

// Per-user queries never run without a user id (the moment between sign-out and sign-in).
export const projectsQuery = (uid: string, orgId: string | "mine") =>
  queryOptions({
    enabled: Boolean(uid),
    queryKey: keys.projects(uid, orgId),
    queryFn: ({ signal }) =>
      api<{ projects: ProjectListItem[] }>("GET", "/projects", {
        signal,
        query: orgId === "mine" ? {} : { organizationId: orgId },
      }).then((r) => r.projects),
    staleTime: 30_000,
  });

export const orgQuery = (uid: string, orgId: string) =>
  queryOptions({
    enabled: Boolean(uid),
    queryKey: keys.org(uid, orgId),
    queryFn: ({ signal }) =>
      api<OrganizationResponse>("GET", `/organizations/${orgId}`, { signal }),
    staleTime: 30_000,
    refetchOnWindowFocus: true,
  });

export const projectQuery = (uid: string, projectId: string) =>
  queryOptions({
    enabled: Boolean(uid),
    queryKey: keys.project(uid, projectId),
    queryFn: ({ signal }) => api<ProjectResponse>("GET", `/projects/${projectId}`, { signal }),
    staleTime: 30_000,
    refetchOnWindowFocus: true,
  });

// Last keyboard or pointer input, for the inbox counts' background refresh (§2.3, W §8.4).
let lastInput = Date.now();
if (typeof window !== "undefined") {
  const note = () => {
    lastInput = Date.now();
  };
  window.addEventListener("pointerdown", note, { capture: true, passive: true });
  window.addEventListener("keydown", note, { capture: true, passive: true });
}

/** Every 120 s while the tab is visible and had input in the last 10 minutes. */
export const countsInterval = (now: number = Date.now()) =>
  typeof document !== "undefined" && !document.hidden && now - lastInput < 10 * 60_000
    ? 120_000
    : false;

export const inboxCountsQuery = (uid: string) =>
  queryOptions({
    enabled: Boolean(uid),
    queryKey: keys.inboxCounts(uid),
    queryFn: ({ signal }) => api<InboxCounts>("GET", "/inbox/counts", { signal }),
    staleTime: 60_000,
    refetchOnWindowFocus: true,
    refetchInterval: () => countsInterval(),
    refetchIntervalInBackground: false,
  });

export const sessionsQuery = (uid: string) =>
  queryOptions({
    enabled: Boolean(uid),
    queryKey: keys.sessions(uid),
    queryFn: ({ signal }) => api<MeSessionsResponse>("GET", "/me/sessions", { signal }),
    staleTime: 30_000,
  });
