import type { ApiClient } from "../api/client";
import { isFailure } from "../api/errors";
import type { PendingInvite } from "../app/state";

// The invite in the URL (widget design §4.2 step 3): looked up on the public endpoint, usable
// only when it is for this project.

interface LookupAnswer {
  invite: { project: { id: string; name: string } | null; invitedBy: { name: string } | null };
  guestAllowed: boolean;
}

export type LookupResult =
  | { ok: true; invite: PendingInvite }
  /** `dead`: unknown, used up, revoked, or for another project. `network`: try again later. */
  | { ok: false; reason: "dead" | "network" };

export async function lookupInvite(
  api: ApiClient,
  token: string,
  projectId: string,
): Promise<LookupResult> {
  try {
    const answer = await api.lookupInvite<LookupAnswer>(token);
    const project = answer.invite.project;
    if (!project || project.id !== projectId) return { ok: false, reason: "dead" };
    return {
      ok: true,
      invite: {
        token,
        inviter: answer.invite.invitedBy?.name ?? null,
        project: project.name,
        guestAllowed: answer.guestAllowed === true,
      },
    };
  } catch (error) {
    if (
      isFailure(error) &&
      (error.status === 404 || error.status === 410 || error.status === 400)
    ) {
      return { ok: false, reason: "dead" };
    }
    return { ok: false, reason: "network" };
  }
}
