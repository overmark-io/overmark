import { useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useSyncExternalStore } from "react";
import { Button } from "#components/button";
import { rememberPlan } from "#lib/plan-hint";
import { useInstance } from "../api/queries/me";
import { signedIn } from "../session";
import { AccountLayout } from "./AccountLayout";
import { Lead } from "./lead";
import { acceptPendingWhenSignedIn, pendingInvite, subscribePendingInvite } from "./pending-invite";
import { SignUpForm } from "./SignUpForm";

// `/sign-up` (dashboard design §5.1): open sign-up, or arriving from an invite (token in memory,
// sent as `x-overmark-invite`). Invite-only without an invite shows the reason, not a form.

export function SignUpScreen() {
  const instance = useInstance().data;
  useEffect(() => {
    if (!instance?.billing) return;
    rememberPlan(new URLSearchParams(location.search).get("plan"));
  }, [instance?.billing]);
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const invite = useSyncExternalStore(subscribePendingInvite, pendingInvite);
  const allowed = instance?.signup === "open" || invite !== null;
  return (
    <AccountLayout
      title={allowed ? "Create your account" : "Sign-up is by invitation"}
      footer={
        <p>
          Already have an account?{" "}
          <Button variant="link" asChild>
            <Link to="/sign-in">Sign in</Link>
          </Button>
        </p>
      }
    >
      {allowed ? (
        <Lead>
          {instance?.billing
            ? "Your first organization gets a 7-day trial. No card required."
            : "An account on this Overmark server."}
        </Lead>
      ) : null}
      {allowed ? (
        <SignUpForm
          button="Create account"
          inviteToken={invite?.token}
          onDone={async ({ email, signedIn: hasSession }) => {
            if (invite) acceptPendingWhenSignedIn();
            if (!hasSession) {
              await navigate({
                to: "/check-email",
                state: { checkEmail: { kind: "verify", email, fromInvite: invite !== null } },
              });
              return;
            }
            await signedIn(queryClient);
            if (!invite) await navigate({ to: "/", replace: true });
          }}
        />
      ) : (
        <p className="text-muted-foreground">
          Sign-up on this instance is by invitation. Ask someone in your team for an invite link.
        </p>
      )}
    </AccountLayout>
  );
}
