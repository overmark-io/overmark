import { useQueryClient } from "@tanstack/react-query";
import { Navigate, useRouter } from "@tanstack/react-router";
import { Mail } from "lucide-react";
import { useEffect, useState } from "react";
import { keys } from "../api/keys";
import { useMe } from "../api/queries/me";
import { AccountLayout } from "./AccountLayout";
import { IconTile } from "./lead";

/**
 * After an invite sign-up, the confirmation link may be opened in another tab of this browser,
 * which signs it in. This tab then learns of the session when it is shown again (focus or
 * visibility) and the pending invite is accepted (§5.1).
 */
function useRecheckOnReturn(enabled: boolean) {
  const queryClient = useQueryClient();
  useMe();
  useEffect(() => {
    if (!enabled) return;
    const recheck = () => {
      if (document.visibilityState === "visible") {
        void queryClient.invalidateQueries({ queryKey: keys.me });
      }
    };
    window.addEventListener("focus", recheck);
    document.addEventListener("visibilitychange", recheck);
    return () => {
      window.removeEventListener("focus", recheck);
      document.removeEventListener("visibilitychange", recheck);
    };
  }, [enabled, queryClient]);
}

// "Check your email" (dashboard design §5.1); its content comes from history state, never the
// URL. A direct visit without state goes to sign-in.

export function CheckEmailScreen() {
  // Read once: while the router moves on (an accepted invite), the next location has no state,
  // and this screen must not answer that with its own redirect.
  const router = useRouter();
  const [state] = useState(() => router.state.location.state.checkEmail);
  useRecheckOnReturn(Boolean(state?.fromInvite));
  if (!state) return <Navigate to="/sign-in" replace />;
  const address = (
    <strong className="font-medium break-all text-foreground" dir="auto">
      {state.email}
    </strong>
  );
  return (
    <AccountLayout title={state.kind === "verify" ? "Confirm your email" : "Check your email"}>
      <div className="flex items-start gap-3">
        <IconTile>
          <Mail strokeWidth={1.5} />
        </IconTile>
        <div className="flex min-w-0 flex-col gap-4 text-muted-foreground">
          {state.kind === "verify" ? (
            <>
              <p>
                We sent a link to {address}. Open it{" "}
                <strong className="font-medium text-foreground">in this browser</strong> to keep the
                password you just chose; opened anywhere else, the address is still confirmed but
                you’ll choose a new password.
              </p>
              {state.fromInvite ? <p>Then come back to this tab to accept the invite.</p> : null}
              <p>
                Didn’t get it? Check spam. You can sign up again with the same address to get a new
                link.
              </p>
            </>
          ) : state.kind === "magic" ? (
            <p>
              We sent a sign-in link to {address} if it can be used here. It works once, for 10
              minutes. Open it on this device.
            </p>
          ) : (
            <p>We sent a link to {address} if there’s an account for it. It works for one hour.</p>
          )}
        </div>
      </div>
    </AccountLayout>
  );
}
