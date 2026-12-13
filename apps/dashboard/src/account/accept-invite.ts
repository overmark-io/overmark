import type { InviteAcceptResponse, InviteLookup } from "@overmark/shared/types";
import type { QueryClient } from "@tanstack/react-query";
import { api } from "../api/client";
import { keys } from "../api/keys";

// Invite lookup and acceptance (dashboard design §5.1). The token travels only in JSON bodies.
// Both are answered for signed-out people too, so a 401 here is an answer, not "signed out".

export const lookupInvite = (token: string, signal?: AbortSignal) =>
  api<InviteLookup>("POST", "/invites/lookup", { body: { token }, signal, quiet401: true });

export async function acceptInvite(
  queryClient: QueryClient,
  token: string,
  name?: string,
): Promise<InviteAcceptResponse> {
  const result = await api<InviteAcceptResponse>("POST", "/invites/accept", {
    body: name ? { token, name } : { token },
    quiet401: true,
  });
  await queryClient.invalidateQueries({ queryKey: keys.me });
  await queryClient.invalidateQueries({
    predicate: (q) => q.queryKey[1] === "projects" || q.queryKey[1] === "org",
  });
  return result;
}

/** Where an accepted invite leads. */
export function inviteTarget(
  m: InviteAcceptResponse["membership"],
):
  | { to: "/p/$projectId"; params: { projectId: string } }
  | { to: "/o/$orgId/projects"; params: { orgId: string } } {
  return m.projectId
    ? { to: "/p/$projectId", params: { projectId: m.projectId } }
    : { to: "/o/$orgId/projects", params: { orgId: m.organizationId } };
}

export const targetName = (lookup: InviteLookup | null) =>
  lookup?.invite.project?.name ?? lookup?.invite.organization.name ?? null;
