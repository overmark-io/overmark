import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { Button } from "#components/button";
import { Note } from "#components/note";
import { TextField } from "#components/text-field";
import * as authApi from "../api/auth";
import { isFailure } from "../api/client";
import { AUTH_MESSAGES, messageFor } from "../api/messages";
import { cooldownText, useCooldown } from "../lib/cooldown";
import { useForm } from "../lib/form";
import { signInSchema } from "./schemas";
import { Challenge } from "./TwoFactor";

// The password and magic-link sign-in form (dashboard design §5.1), shared by `/sign-in` and the
// invite page (with the email locked). The magic link is a text button under the form (S15:
// no "or" rule, no second full-width button).

export function SignInForm({
  emailEnabled,
  lockedEmail,
  onSignedIn,
  onMagicSent,
}: {
  emailEnabled: boolean;
  /** An email invite: the address is fixed. */
  lockedEmail?: string;
  onSignedIn: () => Promise<void> | void;
  onMagicSent: (email: string) => void;
}) {
  const [challenge, setChallenge] = useState(false);
  const cooldown = useCooldown();
  const [magicPending, setMagicPending] = useState(false);
  const form = useForm({
    schema: signInSchema,
    initial: { email: lockedEmail ?? "", password: "" },
    submit: async (data) => {
      try {
        const result = await authApi.signIn(data);
        if (result?.twoFactorRedirect) {
          form.set("password", "");
          setChallenge(true);
          return;
        }
      } catch (error) {
        cooldown.start(error);
        throw error;
      }
      form.set("password", "");
      await onSignedIn();
    },
    mapError: (error) => {
      if (isFailure(error) && error.status === 429) return { message: messageFor(error) };
      if (isFailure(error) && error.code === "INVALID_EMAIL_OR_PASSWORD") {
        return { message: AUTH_MESSAGES.INVALID_EMAIL_OR_PASSWORD as string };
      }
      return null;
    },
  });

  const sendMagic = async () => {
    if (magicPending || cooldown.seconds > 0) return;
    form.setFormError(null);
    const parsed = signInSchema.shape.email.safeParse(form.values.email);
    if (!parsed.success) {
      form.setFieldError("email", parsed.error.issues[0]?.message ?? "Enter your email address.");
      return;
    }
    form.setFieldError("email", null);
    setMagicPending(true);
    try {
      await authApi.signInMagic(parsed.data);
      onMagicSent(parsed.data);
    } catch (error) {
      if (!cooldown.start(error)) form.setFormError(messageFor(error));
    } finally {
      setMagicPending(false);
    }
  };

  if (challenge) return <Challenge onDone={onSignedIn} onCancel={() => setChallenge(false)} />;
  const blocked = cooldown.seconds > 0;
  return (
    <div className="flex flex-col gap-6">
      <form onSubmit={form.onSubmit} noValidate className="flex flex-col gap-4">
        <TextField
          label="Email"
          type="email"
          autoComplete="username"
          inputMode="email"
          autoCapitalize="none"
          spellCheck={false}
          value={form.values.email}
          readOnly={Boolean(lockedEmail)}
          onChange={(e) => form.set("email", e.target.value)}
          onBlur={() => form.touch("email")}
          error={form.errors.email}
        />
        <TextField
          label="Password"
          type="password"
          autoComplete="current-password"
          value={form.values.password}
          onChange={(e) => form.set("password", e.target.value)}
          onBlur={() => form.touch("password")}
          error={form.errors.password}
          aside={
            emailEnabled ? (
              <Button variant="link" asChild className="text-control">
                <Link to="/forgot-password">Forgot password?</Link>
              </Button>
            ) : null
          }
        />
        {blocked ? (
          <Note tone="error" role="alert">
            {cooldownText(cooldown.seconds)}
          </Note>
        ) : form.formError ? (
          <Note tone="error" role="alert">
            {form.formError}
          </Note>
        ) : null}
        <Button
          type="submit"
          size="lg"
          className="mt-1 w-full"
          pending={form.submitting}
          pendingLabel="Signing in…"
          disabled={blocked}
        >
          Sign in
        </Button>
      </form>
      {emailEnabled ? (
        <div>
          <Button
            variant="link"
            onClick={sendMagic}
            pending={magicPending}
            pendingLabel="Sending…"
            disabled={blocked}
          >
            Email me a sign-in link instead
          </Button>
        </div>
      ) : null}
    </div>
  );
}
