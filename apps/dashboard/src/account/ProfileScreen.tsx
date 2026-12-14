import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Button } from "#components/button";
import { CheckboxField } from "#components/checkbox-field";
import { Note } from "#components/note";
import { PageBody, PageFrame, PageHeader, SettingsSection } from "#components/page-header";
import { DirtyFooter, FieldRow } from "#components/settings-rows";
import { useToast } from "#components/toast";
import { Badge } from "#components/ui/badge";
import { Card, CardRows } from "#components/ui/card";
import { FieldDescription, FieldError } from "#components/ui/field";
import { Input } from "#components/ui/input";
import { SettingsRow } from "#components/ui/settings-row";
import * as authApi from "../api/auth";
import { isFailure } from "../api/client";
import { keys } from "../api/keys";
import { AUTH_MESSAGES, messageFor } from "../api/messages";
import { useInstance, useSignedInMe } from "../api/queries/me";
import { cooldownText, useCooldown } from "../lib/cooldown";
import { useForm } from "../lib/form";
import { signOut } from "../session";
import { changePasswordSchema, nameSchema } from "./schemas";

// `/account`: titled in the panel, listed by the settings sidebar ("Account"). A card of rows:
// the name (saves when changed) and the email as text; the password card; Sign out in its own
// card, apart.

function ProfileCard() {
  const me = useSignedInMe();
  const queryClient = useQueryClient();
  const toast = useToast();
  const emailOn = Boolean(useInstance().data?.emailEnabled);
  const cooldown = useCooldown();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const unconfirmed = !me.user.emailVerified && emailOn;
  const form = useForm({
    schema: nameSchema,
    initial: { name: me.user.name },
    submit: async ({ name }) => {
      await authApi.updateName(name);
      await queryClient.invalidateQueries({ queryKey: keys.me });
      toast("Name saved");
    },
  });
  const dirty = form.values.name.trim() !== me.user.name;
  return (
    <SettingsSection title="Profile details">
      <Card>
        <form onSubmit={form.onSubmit} noValidate>
          <FieldRow
            label="Name"
            description="Shown on your comments and replies."
            error={form.errors.name ?? form.formError}
          >
            {({ id, describedBy }) => (
              <Input
                id={id}
                aria-describedby={describedBy}
                aria-invalid={form.errors.name || form.formError ? true : undefined}
                autoComplete="name"
                value={form.values.name}
                onChange={(e) => form.set("name", e.target.value)}
                onBlur={() => form.touch("name")}
              />
            )}
          </FieldRow>
          {/* Save and Cancel only while the field differs from what is saved (S13). */}
          <DirtyFooter
            dirty={dirty}
            pending={form.submitting}
            label="Save"
            onCancel={() => form.reset({ name: me.user.name })}
          />
        </form>
        <div className="border-t border-border">
          <SettingsRow
            label="Email"
            control="auto"
            description={
              unconfirmed ? "Confirm it to get email notifications and sign-in links." : undefined
            }
          >
            <span className="flex min-w-0 flex-wrap items-center gap-2">
              <span className="break-all">{me.user.email}</span>
              {unconfirmed ? <Badge variant="warning">Not confirmed</Badge> : null}
            </span>
          </SettingsRow>
          {unconfirmed ? (
            <div className="flex flex-col items-start gap-2 px-4 pb-4">
              <Button
                variant="secondary"
                pending={pending}
                pendingLabel="Sending…"
                disabled={cooldown.seconds > 0}
                onClick={async () => {
                  setPending(true);
                  setError(null);
                  try {
                    await authApi.sendVerification(me.user.email);
                    toast("Link sent");
                  } catch (e) {
                    if (!cooldown.start(e)) setError(messageFor(e));
                  } finally {
                    setPending(false);
                  }
                }}
              >
                Send confirmation link
              </Button>
              {cooldown.seconds > 0 ? (
                <FieldError>{cooldownText(cooldown.seconds)}</FieldError>
              ) : null}
              {error ? <FieldError>{error}</FieldError> : null}
            </div>
          ) : null}
        </div>
      </Card>
    </SettingsSection>
  );
}

function PasswordSection() {
  const me = useSignedInMe();
  const emailOn = Boolean(useInstance().data?.emailEnabled);
  const toast = useToast();
  const queryClient = useQueryClient();
  const cooldown = useCooldown();
  const [linkPending, setLinkPending] = useState(false);
  const [linkError, setLinkError] = useState<string | null>(null);
  const form = useForm({
    schema: changePasswordSchema,
    initial: { currentPassword: "", newPassword: "", revokeOtherSessions: true },
    submit: async (data) => {
      await authApi.changePassword(data);
      form.reset();
      await queryClient.invalidateQueries({ queryKey: keys.sessions(me.user.id) });
      toast(
        data.revokeOtherSessions
          ? "Password changed. Other devices were signed out."
          : "Password changed",
      );
    },
    mapError: (error) => {
      if (isFailure(error) && error.code === "INVALID_PASSWORD") {
        return { field: "currentPassword", message: AUTH_MESSAGES.INVALID_PASSWORD as string };
      }
      if (
        isFailure(error) &&
        (error.code === "PASSWORD_TOO_SHORT" || error.code === "PASSWORD_TOO_LONG")
      ) {
        return { field: "newPassword", message: "Use 10 to 128 characters." };
      }
      return null;
    },
  });

  if (!me.user.hasPassword) {
    return (
      <SettingsSection title="Password" id="password">
        <Card>
          <SettingsRow
            control="auto"
            label="Password"
            description="You sign in with email links. To also use a password:"
          >
            {emailOn ? (
              <Button
                variant="secondary"
                pending={linkPending}
                pendingLabel="Sending…"
                disabled={cooldown.seconds > 0}
                onClick={async () => {
                  setLinkPending(true);
                  setLinkError(null);
                  try {
                    await authApi.requestReset(me.user.email);
                    toast("Link sent. Check your email.");
                  } catch (e) {
                    if (!cooldown.start(e)) setLinkError(messageFor(e));
                  } finally {
                    setLinkPending(false);
                  }
                }}
              >
                Email me a link to set one
              </Button>
            ) : null}
          </SettingsRow>
          {!emailOn || cooldown.seconds > 0 || linkError ? (
            <div className="flex flex-col gap-1 px-4 pb-4">
              {!emailOn ? (
                <FieldDescription>
                  Email isn’t set up on this instance, so a password can’t be set here.
                </FieldDescription>
              ) : null}
              {cooldown.seconds > 0 ? (
                <FieldError>{cooldownText(cooldown.seconds)}</FieldError>
              ) : null}
              {linkError ? <FieldError>{linkError}</FieldError> : null}
            </div>
          ) : null}
        </Card>
      </SettingsSection>
    );
  }

  return (
    <SettingsSection title="Password" id="password">
      <Card>
        <form onSubmit={form.onSubmit} noValidate>
          <input
            type="text"
            name="username"
            autoComplete="username"
            hidden
            readOnly
            value={me.user.email}
          />
          <CardRows>
            <FieldRow label="Current password" error={form.errors.currentPassword}>
              {({ id, describedBy }) => (
                <Input
                  id={id}
                  aria-describedby={describedBy}
                  aria-invalid={form.errors.currentPassword ? true : undefined}
                  type="password"
                  autoComplete="current-password"
                  value={form.values.currentPassword}
                  onChange={(e) => form.set("currentPassword", e.target.value)}
                  onBlur={() => form.touch("currentPassword")}
                />
              )}
            </FieldRow>
            <FieldRow
              label="New password"
              description="At least 10 characters."
              error={form.errors.newPassword}
            >
              {({ id, describedBy }) => (
                <Input
                  id={id}
                  aria-describedby={describedBy}
                  aria-invalid={form.errors.newPassword ? true : undefined}
                  type="password"
                  autoComplete="new-password"
                  value={form.values.newPassword}
                  onChange={(e) => form.set("newPassword", e.target.value)}
                  onBlur={() => form.touch("newPassword")}
                />
              )}
            </FieldRow>
          </CardRows>
          {form.formError ? (
            <div className="border-t border-border px-4 py-3">
              <Note tone="error" role="alert">
                {form.formError}
              </Note>
            </div>
          ) : null}
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border px-4 py-2">
            <CheckboxField
              label="Sign out of other devices"
              className="w-auto"
              checked={form.values.revokeOtherSessions}
              onCheckedChange={(checked) => form.set("revokeOtherSessions", checked === true)}
            />
            <Button type="submit" pending={form.submitting}>
              Change password
            </Button>
          </div>
        </form>
      </Card>
    </SettingsSection>
  );
}

export function ProfileScreen() {
  const cloud = useInstance().data?.cloud;
  const enabled = useSignedInMe().user.twoFactorEnabled;
  return (
    <PageFrame>
      <PageHeader title="Profile" description="Your name, email and password on this instance." />
      <PageBody>
        <ProfileCard />
        <PasswordSection />
        {cloud && (
          <SettingsSection title="Two-factor authentication">
            <Card>
              <SettingsRow
                control="auto"
                label={enabled ? "Enabled" : "Not enabled"}
                description="Use a code from your authenticator app when you sign in."
              >
                <Button variant="secondary" asChild>
                  <a href="/two-factor">
                    {enabled
                      ? "Manage two-factor authentication"
                      : "Set up two-factor authentication"}
                  </a>
                </Button>
              </SettingsRow>
            </Card>
          </SettingsSection>
        )}
        {/* Apart from Change password (emil: destructive actions away from the main one). */}
        <SettingsSection title="Session">
          <Card>
            <SettingsRow
              control="auto"
              label="Sign out"
              description="Sign out of this dashboard in this browser."
            >
              <Button variant="secondary" onClick={() => void signOut()}>
                Sign out
              </Button>
            </SettingsRow>
          </Card>
        </SettingsSection>
      </PageBody>
    </PageFrame>
  );
}
