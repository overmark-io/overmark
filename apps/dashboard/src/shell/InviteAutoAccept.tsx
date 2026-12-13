import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useRef, useSyncExternalStore } from "react";
import { useToast } from "#components/toast";
import { acceptInvite, inviteTarget } from "../account/accept-invite";
import {
  clearPendingInvite,
  pendingInvite,
  setPendingInvite,
  subscribePendingInvite,
} from "../account/pending-invite";
import { useMe } from "../api/queries/me";

// While a pending invite the person chose to act on exists, the signed-in boot path (including
// the focus refetch of `/me`) accepts it (dashboard design §5.1): a confirmation link opened in
// another tab of the same browser therefore completes the invite in this one. A refusal goes
// back to the invite page, which shows the matching row.

export function InviteAutoAccept() {
  const pending = useSyncExternalStore(subscribePendingInvite, pendingInvite);
  const me = useMe().data;
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const toast = useToast();
  const running = useRef(false);

  useEffect(() => {
    if (!pending?.accept || !me?.user || running.current) return;
    running.current = true;
    const token = pending.token;
    void acceptInvite(queryClient, token)
      .then(async (result) => {
        clearPendingInvite();
        toast(
          result.alreadyMember
            ? "You already have this access."
            : pending.name
              ? `You joined ${pending.name}`
              : "You joined.",
        );
        await navigate({ ...inviteTarget(result.membership), replace: true });
      })
      .catch(async () => {
        // Back to the page, without auto-accept, to show why.
        setPendingInvite(token, pending.name);
        await navigate({ to: "/invite", replace: true });
      })
      .finally(() => {
        running.current = false;
      });
  }, [pending, me, queryClient, navigate, toast]);
  return null;
}
