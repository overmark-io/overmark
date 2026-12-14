import type { Branding } from "../../services/branding";
import { EmailButton, EmailHeading, EmailLayout, EmailText } from "./layout";

// Account emails. They have no organization, so they carry Overmark's default branding.

// No name in the account emails: the name on an unverified account was chosen by whoever
// signed up first, perhaps not the mailbox owner (review N5).

export function VerifyEmail({ branding, url }: { branding: Branding; url: string }) {
  return (
    <EmailLayout branding={branding} preview="Confirm your email address to finish signing up.">
      <EmailHeading>Confirm your email address</EmailHeading>
      <EmailText>
        Confirm that this is your email address to finish setting up your {branding.brandName}{" "}
        account.
      </EmailText>
      <EmailButton href={url} color={branding.color}>
        Confirm email
      </EmailButton>
      <EmailText muted>
        The link works for 24 hours. If you did not sign up, you can ignore this email.
      </EmailText>
    </EmailLayout>
  );
}

export function ResetPassword({ branding, url }: { branding: Branding; url: string }) {
  return (
    <EmailLayout branding={branding} preview="Choose a new password for your account.">
      <EmailHeading>Reset your password</EmailHeading>
      <EmailText>
        Someone asked to reset the password for your account. Choose a new one here:
      </EmailText>
      <EmailButton href={url} color={branding.color}>
        Reset password
      </EmailButton>
      <EmailText muted>
        The link works for one hour. Resetting signs you out everywhere else. If you did not ask for
        this, ignore this email; your password stays the same.
      </EmailText>
    </EmailLayout>
  );
}

export function MagicLink({
  branding,
  url,
  expiresInMinutes,
}: {
  branding: Branding;
  url: string;
  expiresInMinutes: number;
}) {
  return (
    <EmailLayout branding={branding} preview="Your link to sign in.">
      <EmailHeading>Sign in</EmailHeading>
      <EmailText>Use this link to sign in. It works once.</EmailText>
      <EmailButton href={url} color={branding.color}>
        Sign in
      </EmailButton>
      <EmailText muted>
        The link expires in {expiresInMinutes} minutes. If you did not ask for it, you can ignore
        this email.
      </EmailText>
    </EmailLayout>
  );
}

export function SignupAlert({ branding, url }: { branding: Branding; url: string }) {
  return (
    <EmailLayout branding={branding} preview="Sign-ups have reached the hourly limit.">
      <EmailHeading>Cloud sign-up limit reached</EmailHeading>
      <EmailText>
        Requests to create new accounts are returning 429 until the hourly window resets. Check the
        server logs and email sending volume for unusual activity.
      </EmailText>
      <EmailButton href={url} color={branding.color}>
        Open instance settings
      </EmailButton>
    </EmailLayout>
  );
}
