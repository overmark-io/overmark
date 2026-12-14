import { Button } from "#components/button";
import { Note } from "#components/note";
import { TextField } from "#components/text-field";
import * as authApi from "../api/auth";
import { isFailure } from "../api/client";
import { AUTH_MESSAGES, messageFor } from "../api/messages";
import { useInstance } from "../api/queries/me";
import { cooldownText, useCooldown } from "../lib/cooldown";
import { useForm } from "../lib/form";
import { signUpSchema } from "./schemas";

// Name, email, password (dashboard design §5.1): the first account, open sign-up, and sign-up
// for an invite (header `x-overmark-invite`, email locked for an email invite).

export function SignUpForm({
  button,
  lockedEmail,
  inviteToken,
  onDone,
  closedText = AUTH_MESSAGES.SIGNUP_CLOSED as string,
}: {
  button: string;
  lockedEmail?: string;
  inviteToken?: string | null;
  /** `signedIn`: the answer set a session cookie (email off). */
  onDone: (result: { email: string; signedIn: boolean }) => Promise<void> | void;
  /** The text for 403 `SIGNUP_CLOSED` on this screen. */
  closedText?: string;
}) {
  const legal = useInstance().data?.legal;
  const cooldown = useCooldown();
  const form = useForm({
    schema: signUpSchema,
    initial: { name: "", email: lockedEmail ?? "", password: "" },
    submit: async (data) => {
      let result: Awaited<ReturnType<typeof authApi.signUp>>;
      try {
        result = await authApi.signUp(data, inviteToken);
      } catch (error) {
        cooldown.start(error);
        throw error;
      }
      form.set("password", "");
      // With email off Better Auth signs in at once and answers with a token; with email on it
      // answers the same generic 200 for every address (no token).
      await onDone({ email: data.email, signedIn: Boolean(result?.token) });
    },
    mapError: (error) => {
      if (!isFailure(error)) return null;
      if (error.status === 429) return { message: messageFor(error) };
      if (error.code === "SIGNUP_CLOSED") return { message: closedText };
      if (error.code === "PASSWORD_TOO_SHORT" || error.code === "PASSWORD_TOO_LONG") {
        return { field: "password", message: "Use 10 to 128 characters." };
      }
      if (error.code.startsWith("USER_ALREADY_EXISTS")) {
        return { field: "email", message: AUTH_MESSAGES.USER_ALREADY_EXISTS as string };
      }
      if (error.code === "INVALID_EMAIL") {
        return { field: "email", message: AUTH_MESSAGES.INVALID_EMAIL as string };
      }
      return null;
    },
  });
  const blocked = cooldown.seconds > 0;
  return (
    <form onSubmit={form.onSubmit} noValidate className="flex flex-col gap-4">
      <TextField
        label="Name"
        autoComplete="name"
        value={form.values.name}
        onChange={(e) => form.set("name", e.target.value)}
        onBlur={() => form.touch("name")}
        error={form.errors.name}
      />
      <TextField
        label="Email"
        type="email"
        autoComplete="email"
        inputMode="email"
        autoCapitalize="none"
        spellCheck={false}
        readOnly={Boolean(lockedEmail)}
        value={form.values.email}
        onChange={(e) => form.set("email", e.target.value)}
        onBlur={() => form.touch("email")}
        error={form.errors.email}
      />
      <TextField
        label="Password"
        type="password"
        autoComplete="new-password"
        description="At least 10 characters."
        value={form.values.password}
        onChange={(e) => form.set("password", e.target.value)}
        onBlur={() => form.touch("password")}
        error={form.errors.password}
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
        pendingLabel="Creating account…"
        disabled={blocked}
      >
        {button}
      </Button>
      {legal && (
        <p className="text-meta text-muted-foreground">
          {legal.terms && (
            <>
              By creating an account you agree to the{" "}
              <a className="underline" href={legal.terms} target="_blank" rel="noreferrer">
                terms of service
              </a>
              .{" "}
            </>
          )}
          {legal.privacy && (
            <>
              Read the{" "}
              <a className="underline" href={legal.privacy} target="_blank" rel="noreferrer">
                privacy policy
              </a>
              .
            </>
          )}
        </p>
      )}
    </form>
  );
}
