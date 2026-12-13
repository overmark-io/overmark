import { useQueryClient } from "@tanstack/react-query";
import { getRouteApi, Link, useNavigate } from "@tanstack/react-router";
import { Button } from "#components/button";
import { Note } from "#components/note";
import { useInstance } from "../api/queries/me";
import { safeNext, storeNext } from "../lib/next";
import { signedIn } from "../session";
import { AccountLayout } from "./AccountLayout";
import { SignInForm } from "./SignInForm";

// `/sign-in` (dashboard design §5.1). On success: a clean cache, the new `/me`, then `next`.

const route = getRouteApi("/sign-in");

const NOTICES = {
  "signed-out": "You were signed out.",
  "password-changed": "Password changed. Sign in with your new password.",
} as const;

export function SignInScreen() {
  const { next, notice } = route.useSearch();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const instance = useInstance().data;
  const emailEnabled = Boolean(instance?.emailEnabled);
  return (
    <AccountLayout
      title="Sign in"
      footer={
        instance?.signup === "open" ? (
          <p>
            No account?{" "}
            <Button variant="link" asChild>
              <Link to="/sign-up">Create one</Link>
            </Button>
          </p>
        ) : null
      }
    >
      {notice ? (
        <Note tone={notice === "password-changed" ? "ok" : "info"} role="status" className="mb-6">
          {NOTICES[notice]}
        </Note>
      ) : null}
      <SignInForm
        emailEnabled={emailEnabled}
        onSignedIn={async () => {
          await signedIn(queryClient);
          await navigate({ href: safeNext(next), replace: true });
        }}
        onMagicSent={(email) => {
          if (next) storeNext(safeNext(next));
          void navigate({ to: "/check-email", state: { checkEmail: { kind: "magic", email } } });
        }}
      />
    </AccountLayout>
  );
}
