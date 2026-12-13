import { getRouteApi, Link, useNavigate } from "@tanstack/react-router";
import { useLayoutEffect, useState } from "react";
import { Button } from "#components/button";
import { Note } from "#components/note";
import { TextField } from "#components/text-field";
import * as authApi from "../api/auth";
import { isFailure } from "../api/client";
import { AUTH_MESSAGES } from "../api/messages";
import { useInstance } from "../api/queries/me";
import { cooldownText, useCooldown } from "../lib/cooldown";
import { useForm } from "../lib/form";
import { AccountLayout } from "./AccountLayout";
import { Lead } from "./lead";
import { emailOnlySchema, resetSchema } from "./schemas";

// Forgot and reset password (dashboard design §5.1). Both need email; without it they say so.

function EmailOff() {
  return (
    <AccountLayout title="Email is off">
      <Lead>
        Password reset needs email, which isn’t set up on this instance. Ask the person who runs it
        to reset your password or to set up email.
      </Lead>
      <Button variant="secondary" size="lg" className="w-full" asChild>
        <Link to="/sign-in">Back to sign in</Link>
      </Button>
    </AccountLayout>
  );
}

export function ForgotPasswordScreen() {
  const instance = useInstance().data;
  const navigate = useNavigate();
  const cooldown = useCooldown();
  const form = useForm({
    schema: emailOnlySchema,
    initial: { email: "" },
    submit: async ({ email }) => {
      try {
        await authApi.requestReset(email);
      } catch (error) {
        // Whatever the answer, the same next screen, except when throttled.
        if (cooldown.start(error)) throw error;
      }
      await navigate({ to: "/check-email", state: { checkEmail: { kind: "reset", email } } });
    },
    mapError: (error) => (isFailure(error) && error.status === 429 ? { message: "" } : null),
  });
  if (instance && !instance.emailEnabled) return <EmailOff />;
  const blocked = cooldown.seconds > 0;
  return (
    <AccountLayout
      title="Reset your password"
      footer={
        <Button variant="link" asChild>
          <Link to="/sign-in">Back to sign in</Link>
        </Button>
      }
    >
      <Lead>Enter your email address and we’ll send you a link to choose a new password.</Lead>
      <form onSubmit={form.onSubmit} noValidate className="flex flex-col gap-4">
        <TextField
          label="Email"
          type="email"
          autoComplete="email"
          inputMode="email"
          autoCapitalize="none"
          spellCheck={false}
          value={form.values.email}
          onChange={(e) => form.set("email", e.target.value)}
          onBlur={() => form.touch("email")}
          error={form.errors.email}
        />
        {blocked ? (
          <Note tone="error" role="alert">
            {cooldownText(cooldown.seconds)}
          </Note>
        ) : null}
        <Button
          type="submit"
          size="lg"
          className="mt-1 w-full"
          pending={form.submitting}
          pendingLabel="Sending…"
          disabled={blocked}
        >
          Send reset link
        </Button>
      </form>
    </AccountLayout>
  );
}

const route = getRouteApi("/reset-password");

export function ResetPasswordScreen() {
  const search = route.useSearch();
  const instance = useInstance().data;
  const navigate = useNavigate();
  // The token leaves the address bar before the first paint and lives in state only (§10.2).
  const [token] = useState(() => search.token ?? null);
  const [error] = useState(() => search.error ?? null);
  useLayoutEffect(() => {
    if (location.search) history.replaceState(null, "", "/reset-password");
  }, []);
  const [expired, setExpired] = useState(false);
  const form = useForm({
    schema: resetSchema,
    initial: { password: "", repeat: "" },
    submit: async (data) => {
      await authApi.resetPassword({ newPassword: data.password, token: token ?? "" });
      await navigate({ to: "/sign-in", search: { notice: "password-changed" }, replace: true });
    },
    mapError: (e) => {
      if (isFailure(e) && (e.code === "INVALID_TOKEN" || e.code === "TOKEN_EXPIRED")) {
        setExpired(true);
        return { message: AUTH_MESSAGES.INVALID_TOKEN as string };
      }
      if (isFailure(e) && (e.code === "PASSWORD_TOO_SHORT" || e.code === "PASSWORD_TOO_LONG")) {
        return { field: "password", message: "Use 10 to 128 characters." };
      }
      return null;
    },
  });
  if (instance && !instance.emailEnabled) return <EmailOff />;
  if (!token || error || expired) {
    return (
      <AccountLayout title="This reset link has expired or was used.">
        <Lead>Reset links work once, for one hour.</Lead>
        <Button size="lg" className="w-full" asChild>
          <Link to="/forgot-password">Ask for a new one</Link>
        </Button>
      </AccountLayout>
    );
  }
  return (
    <AccountLayout title="Choose a new password">
      <Lead>You’ll be signed out everywhere else.</Lead>
      <form onSubmit={form.onSubmit} noValidate className="flex flex-col gap-4">
        <input type="text" name="username" autoComplete="username" hidden readOnly value="" />
        <TextField
          label="New password"
          type="password"
          autoComplete="new-password"
          description="At least 10 characters."
          value={form.values.password}
          onChange={(e) => form.set("password", e.target.value)}
          onBlur={() => form.touch("password")}
          error={form.errors.password}
        />
        <TextField
          label="Repeat password"
          type="password"
          autoComplete="new-password"
          value={form.values.repeat}
          onChange={(e) => form.set("repeat", e.target.value)}
          onBlur={() => form.touch("repeat")}
          error={form.errors.repeat}
        />
        {form.formError ? (
          <Note tone="error" role="alert">
            {form.formError}
          </Note>
        ) : null}
        <Button type="submit" size="lg" className="mt-1 w-full" pending={form.submitting}>
          Change password
        </Button>
      </form>
    </AccountLayout>
  );
}
