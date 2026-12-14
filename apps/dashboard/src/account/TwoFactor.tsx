import { useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { type FormEvent, useState } from "react";
import { Button } from "#components/button";
import { CheckboxField } from "#components/checkbox-field";
import { CodeBlock, CopyField } from "#components/copy-field";
import { Note } from "#components/note";
import { TextField } from "#components/text-field";
import { factor } from "../api/auth";
import { isFailure } from "../api/client";
import { messageFor } from "../api/messages";
import { useMe } from "../api/queries/me";
import { signedIn, signOut } from "../session";
import { AccountLayout } from "./AccountLayout";
import { Lead } from "./lead";

type Done = () => Promise<void> | void;
export function Challenge({
  onDone,
  onCancel,
  enrolling = false,
}: {
  onDone: Done;
  onCancel?: () => void;
  enrolling?: boolean;
}) {
  const [backup, setBackup] = useState(false);
  const [code, setCode] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (pending) return;
    if (!backup && !/^\d{6}$/.test(code.trim())) {
      setError("Enter the six digits from your authenticator.");
      return;
    }
    setPending(true);
    setError("");
    try {
      await factor(backup ? "verify-backup-code" : "verify-totp", { code: code.trim() });
      setCode("");
      await onDone();
    } catch (err) {
      setError(
        isFailure(err) && [400, 401, 403].includes(err.status)
          ? backup
            ? "That backup code didn’t work. Try an unused code or sign in again."
            : "That code didn’t work. Try the latest code or sign in again."
          : messageFor(err),
      );
    } finally {
      setPending(false);
    }
  }
  return (
    <form onSubmit={submit} className="flex flex-col gap-4">
      <TextField
        key={String(backup)}
        label={backup ? "Backup code" : "Authenticator code"}
        inputMode={backup ? "text" : "numeric"}
        autoCapitalize="none"
        spellCheck={false}
        autoComplete="one-time-code"
        required
        value={code}
        onChange={(e) => {
          setError("");
          setCode(e.target.value);
        }}
        description={
          backup
            ? "Enter one of your unused backup codes."
            : "Enter the six digits from your authenticator app."
        }
        error={error}
      />
      <Button type="submit" size="lg" pending={pending} pendingLabel="Verifying…">
        {enrolling ? "Enable two-factor authentication" : "Verify and sign in"}
      </Button>
      {onCancel && (
        <div className="flex flex-wrap justify-between gap-3">
          <Button
            variant="link"
            disabled={pending}
            onClick={() => {
              setBackup(!backup);
              setCode("");
              setError("");
            }}
          >
            {backup ? "Use authenticator instead" : "Use a backup code"}
          </Button>
          <Button variant="link" disabled={pending} onClick={onCancel}>
            Back to sign in
          </Button>
        </div>
      )}
    </form>
  );
}

export function TwoFactor() {
  const me = useMe().data;
  const enabled = !!me?.user?.twoFactorEnabled;
  const navigate = useNavigate();
  const client = useQueryClient();
  const [setup, setSetup] = useState<{ secret: string; codes: string[] } | null>(null);
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const [saved, setSaved] = useState(false);
  const [verify, setVerify] = useState(false);
  const [disable, setDisable] = useState(false);
  const done = async () => {
    await signedIn(client);
    await navigate({ to: me?.user ? "/account" : "/", replace: true });
  };
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (pending) return;
    setPending(true);
    setError("");
    try {
      if (disable) {
        await factor("disable", { password });
        await done();
        return;
      }
      const result = await factor<{ totpURI?: string; backupCodes: string[] }>(
        enabled ? "generate-backup-codes" : "enable",
        { password },
      );
      setPassword("");
      setSetup({
        secret: result.totpURI ? (new URL(result.totpURI).searchParams.get("secret") ?? "") : "",
        codes: result.backupCodes,
      });
    } catch (err) {
      setError(
        isFailure(err) && err.status === 401
          ? "Check your password or sign in again."
          : messageFor(err),
      );
    } finally {
      setPending(false);
    }
  }
  const title = verify
    ? "Verify your setup"
    : setup
      ? "Save your backup codes"
      : disable
        ? "Turn off two-factor authentication"
        : enabled
          ? "Replace backup codes"
          : "Set up two-factor authentication";
  return (
    <AccountLayout
      title={title}
      footer={
        me?.user ? (
          <Button variant="link" asChild>
            <Link to="/account">Back to profile</Link>
          </Button>
        ) : (
          <Button variant="link" onClick={() => void signOut()}>
            Sign out
          </Button>
        )
      }
    >
      {verify && setup ? (
        <>
          <Lead>Add Overmark to your authenticator app using this time-based setup key.</Lead>
          <div className="mb-6">
            <CopyField label="Setup key" copyLabel="Copy setup key" value={setup.secret} />
          </div>
          <Challenge enrolling onDone={done} />
        </>
      ) : setup ? (
        <>
          <Lead>
            Keep these codes somewhere safe. Each works once if you lose your authenticator. You
            won’t see them again.
          </Lead>
          <CodeBlock
            label="Single-use codes"
            value={setup.codes.join("\n")}
            copyLabel="Copy backup codes"
          />
          <CheckboxField
            required
            label="I’ve saved my backup codes"
            checked={saved}
            onCheckedChange={(v) => setSaved(v === true)}
          />
          <Button
            size="lg"
            disabled={!saved}
            onClick={() => (enabled ? void done() : setVerify(true))}
          >
            {enabled ? "Done" : "Set up authenticator"}
          </Button>
        </>
      ) : (
        <>
          <Lead>
            {disable
              ? "Your password alone will give access to your account."
              : enabled
                ? "Your old codes will stop working immediately."
                : me?.user
                  ? "Use your password and an authenticator app to sign in."
                  : "Instance admins must use an authenticator app. Confirm your password to begin."}
          </Lead>
          <form className="flex flex-col gap-4" onSubmit={submit}>
            <TextField
              type="password"
              required
              label="Password"
              autoComplete="current-password"
              value={password}
              onChange={(e) => {
                setPassword(e.target.value);
                setError("");
              }}
              aside={
                <Button variant="link" asChild>
                  <Link to="/forgot-password">Set or reset password</Link>
                </Button>
              }
            />
            {error && (
              <Note tone="error" role="alert">
                {error}
              </Note>
            )}
            <Button type="submit" size="lg" pending={pending} pendingLabel="Confirming…">
              {disable ? "Confirm and turn off" : enabled ? "Replace backup codes" : "Continue"}
            </Button>
            {enabled && !me?.isInstanceAdmin && (
              <Button variant="link" disabled={pending} onClick={() => setDisable(!disable)}>
                {disable ? "Cancel" : "Turn off two-factor authentication"}
              </Button>
            )}
          </form>
        </>
      )}
    </AccountLayout>
  );
}
