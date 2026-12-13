import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { keys } from "../api/keys";
import { useInstance } from "../api/queries/me";
import { signedIn } from "../session";
import { AccountLayout } from "./AccountLayout";
import { Lead } from "./lead";
import { SignUpForm } from "./SignUpForm";

// `/setup` (dashboard design §5.1): the first account becomes the instance admin. With email on
// the role is claimed when the address is confirmed (D2), so the person goes to check-email.

export function SetupScreen() {
  const instance = useInstance().data;
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  return (
    <AccountLayout title="Set up Overmark">
      <Lead>
        The first account becomes the instance admin: it manages sign-up, organizations and email
        for everyone on this server.
      </Lead>
      <SignUpForm
        button="Create admin account"
        closedText="This server only accepts its configured admin address for the first account."
        onDone={async ({ email, signedIn: hasSession }) => {
          if (instance?.emailEnabled || !hasSession) {
            await navigate({
              to: "/check-email",
              state: { checkEmail: { kind: "verify", email } },
            });
            return;
          }
          await queryClient.invalidateQueries({ queryKey: keys.instance });
          await signedIn(queryClient);
          await navigate({ to: "/", replace: true });
        }}
      />
    </AccountLayout>
  );
}
