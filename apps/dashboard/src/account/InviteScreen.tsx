import type { InviteLookup } from "@overmark/shared/types";
import { useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { type ReactNode, useEffect, useLayoutEffect, useState, useSyncExternalStore } from "react";
import { Button } from "#components/button";
import { Note } from "#components/note";
import { Monogram } from "#components/person-avatar";
import { TextField } from "#components/text-field";
import { useToast } from "#components/toast";
import { Skeleton } from "#components/ui/skeleton";
import { isFailure } from "../api/client";
import { messageFor } from "../api/messages";
import { useInstance, useMe } from "../api/queries/me";
import { useForm } from "../lib/form";
import { inviteRoleWord } from "../lib/roles";
import { shortDate } from "../lib/time";
import { signedIn, signOut } from "../session";
import { AccountLayout } from "./AccountLayout";
import { acceptInvite, inviteTarget, lookupInvite, targetName } from "./accept-invite";
import { Lead } from "./lead";
import {
  acceptPendingWhenSignedIn,
  clearPendingInvite,
  parseInviteFragment,
  pendingInvite,
  setPendingInvite,
  subscribePendingInvite,
} from "./pending-invite";
import { SignInForm } from "./SignInForm";
import { SignUpForm } from "./SignUpForm";
import { inviteNameSchema } from "./schemas";

// `/invite#omi_…` (dashboard design §5.1). The fragment is read and removed from the address bar
// before the first paint; the token lives in memory only (pending-invite.ts) and is sent only in
// JSON bodies and the sign-up header.

type Lookup =
  | { state: "loading" }
  | { state: "ok"; data: InviteLookup }
  | { state: "missing" }
  | { state: "not-found" }
  | { state: "unavailable"; reason: string | null }
  | { state: "error"; message: string };

const REASONS: Record<string, string> = {
  expired: "This invite has expired",
  revoked: "This invite was withdrawn",
  used: "This invite has been used",
};

function Bold({ children }: { children: ReactNode }) {
  return (
    <strong className="font-medium text-foreground" dir="auto">
      {children}
    </strong>
  );
}

/**
 * Reads the fragment before paint, and again when only the fragment changes (another invite
 * link opened in this tab), and hands back the token for this page.
 */
function useInviteToken(): string | null {
  const pending = useSyncExternalStore(subscribePendingInvite, pendingInvite);
  useLayoutEffect(() => {
    const take = () => {
      const fromHash = parseInviteFragment(location.hash);
      if (location.hash) history.replaceState(null, "", "/invite");
      if (fromHash) setPendingInvite(fromHash);
    };
    take();
    window.addEventListener("hashchange", take);
    return () => window.removeEventListener("hashchange", take);
  }, []);
  return pending?.token ?? null;
}

export function InviteScreen() {
  const token = useInviteToken();
  // Leaving the page drops a token the person did not act on.
  useEffect(
    () => () => {
      if (!pendingInvite()?.accept) clearPendingInvite();
    },
    [],
  );
  // A new token is a new page: no state of the previous invite carries over.
  return <InvitePage key={token ?? "none"} token={token} />;
}

function InvitePage({ token }: { token: string | null }) {
  const instance = useInstance().data;
  const meQuery = useMe();
  const me = meQuery.data ?? null;
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const toast = useToast();
  const [lookup, setLookup] = useState<Lookup>({ state: "loading" });
  const [mode, setMode] = useState<"choose" | "sign-in" | "sign-up">("choose");
  const [accepting, setAccepting] = useState(false);
  const [acceptError, setAcceptError] = useState<string | null>(null);
  const [already, setAlready] = useState<{ to: ReturnType<typeof inviteTarget> } | null>(null);

  useEffect(() => {
    if (!token) {
      setLookup({ state: "missing" });
      return;
    }
    const controller = new AbortController();
    setLookup({ state: "loading" });
    lookupInvite(token, controller.signal)
      .then((data) => {
        setLookup({ state: "ok", data });
        const name = targetName(data);
        if (name) setPendingInvite(token, name);
      })
      .catch((error: unknown) => {
        if ((error as { name?: string }).name === "AbortError") return;
        if (isFailure(error) && error.code === "invite_not_found")
          setLookup({ state: "not-found" });
        else if (isFailure(error) && error.code === "invite_unavailable") {
          const reason = typeof error.details.reason === "string" ? error.details.reason : null;
          setLookup({ state: "unavailable", reason });
        } else setLookup({ state: "error", message: messageFor(error) });
      });
    return () => controller.abort();
  }, [token]);

  const accept = async (name?: string) => {
    if (!token || accepting) return;
    setAccepting(true);
    setAcceptError(null);
    try {
      const result = await acceptInvite(queryClient, token, name);
      if (result.session) await signedIn(queryClient);
      const target = inviteTarget(result.membership);
      if (result.alreadyMember) {
        setAlready({ to: target });
        clearPendingInvite();
        return;
      }
      const label = lookup.state === "ok" ? targetName(lookup.data) : null;
      clearPendingInvite();
      toast(label ? `You joined ${label}` : "You joined.");
      await navigate({ ...target, replace: true });
    } catch (error) {
      if (isFailure(error) && error.code === "invite_unavailable") {
        const reason = typeof error.details.reason === "string" ? error.details.reason : null;
        setLookup({ state: "unavailable", reason });
      } else if (isFailure(error) && error.code === "invite_not_found") {
        setLookup({ state: "not-found" });
      } else if (isFailure(error) && error.code === "sign_in_required") {
        await queryClient.invalidateQueries({ queryKey: ["me"] });
        setMode("sign-in");
      } else {
        setAcceptError(messageFor(error));
      }
    } finally {
      setAccepting(false);
    }
  };

  if (lookup.state === "missing") {
    return (
      <AccountLayout title="Open your invite link">
        <Lead>Open the invite link from your email or message again.</Lead>
      </AccountLayout>
    );
  }
  if (lookup.state === "not-found") {
    return (
      <AccountLayout title="This invite link doesn’t work.">
        <Lead>Check that you opened the whole link, or ask for a new one.</Lead>
      </AccountLayout>
    );
  }
  if (lookup.state === "unavailable") {
    return (
      <AccountLayout title={REASONS[lookup.reason ?? ""] ?? "This invite isn’t available any more"}>
        <Lead>Ask the person who invited you for a new one.</Lead>
      </AccountLayout>
    );
  }
  if (lookup.state === "error") {
    return (
      <AccountLayout title="Couldn’t open this invite">
        <Note tone="error" role="alert">
          {lookup.message}
        </Note>
      </AccountLayout>
    );
  }
  if (lookup.state === "loading" || meQuery.isPending) {
    return (
      <AccountLayout title={<Skeleton className="h-8 w-56" />}>
        <div className="flex flex-col gap-3" aria-busy="true">
          <div className="flex items-start gap-3 rounded-lg bg-background p-4 shadow-1">
            <Skeleton className="size-8 flex-none rounded-md" />
            <div className="flex flex-1 flex-col gap-2">
              <Skeleton className="h-4 w-full" />
              <Skeleton className="h-4 w-3/4" />
              <Skeleton className="h-3 w-1/2" />
            </div>
          </div>
          <Skeleton className="mt-3 h-9 w-full coarse:h-11" />
        </div>
      </AccountLayout>
    );
  }

  const { invite, branding } = lookup.data;
  const role = inviteRoleWord(invite.scope, invite.role);
  const target = invite.project?.name ?? invite.organization.name;
  const signedInUser = me?.user ?? null;
  const emailInvite = invite.type === "email" && invite.email !== null;
  const emailMatches =
    signedInUser && emailInvite && signedInUser.email.toLowerCase() === invite.email;

  if (already) {
    return (
      <AccountLayout title="You already have this access.">
        <Button size="lg" className="w-full" asChild>
          <Link {...already.to}>
            Open{" "}
            <span className="name inline-block max-w-[220px]" dir="auto" title={target}>
              {target}
            </span>
          </Link>
        </Button>
      </AccountLayout>
    );
  }

  // The invite as a card: the target's tile and name, who invited and as what, what the role may
  // do, and when it expires.
  const summary = (
    <div className="mb-6 flex items-start gap-3 rounded-lg bg-background p-4 shadow-1">
      <Monogram name={target} seed={target} className="size-8 rounded-md text-[13px]" />
      <div className="flex min-w-0 flex-col gap-1 text-muted-foreground">
        <p className="text-foreground">
          {invite.invitedBy ? (
            <>
              <Bold>{invite.invitedBy.name}</Bold> invited you as {role.word}.
            </>
          ) : (
            <>You’re invited as {role.word}.</>
          )}
        </p>
        <p>{role.explanation}</p>
        {/* One line (subtraction list): "Demo Agency · expires Dec 19". */}
        <p className="text-meta">
          {invite.scope === "project" ? (
            <>
              <span dir="auto">{invite.organization.name}</span> ·{" "}
            </>
          ) : null}
          {invite.scope === "project" ? "expires" : "Expires"} {shortDate(invite.expiresAt)}
        </p>
      </div>
    </div>
  );

  const title = (
    <>
      Join{" "}
      <span dir="auto" className="[overflow-wrap:anywhere]">
        {target}
      </span>
    </>
  );
  const eyebrow =
    branding.brandName !== "Overmark" ? <span dir="auto">{branding.brandName}</span> : undefined;
  const brand = eyebrow ? branding.color : null;
  const errorNote = acceptError ? (
    <Note tone="error" role="alert" className="mb-4">
      {acceptError}
    </Note>
  ) : null;
  const emailOn = Boolean(instance?.emailEnabled);

  // Signed in.
  if (signedInUser) {
    if (emailInvite && !emailMatches) {
      return (
        <AccountLayout title={title} eyebrow={eyebrow} brandColor={brand}>
          {summary}
          <Note tone="warn" className="mb-4">
            This invite is for <Bold>{invite.email}</Bold>. You’re signed in as{" "}
            <Bold>{signedInUser.email}</Bold>.
          </Note>
          <Button
            size="lg"
            className="w-full"
            onClick={async () => {
              await signOut({ stay: true });
              setMode("sign-in");
            }}
          >
            Sign out and continue
          </Button>
        </AccountLayout>
      );
    }
    return (
      <AccountLayout title={title} eyebrow={eyebrow} brandColor={brand}>
        {summary}
        {errorNote}
        <div className="flex flex-col gap-3">
          <Button
            size="lg"
            className="w-full"
            pending={accepting}
            pendingLabel="Joining…"
            onClick={() => accept()}
          >
            <span className="name" title={`${signedInUser.name} (${signedInUser.email})`}>
              Accept as {signedInUser.name} ({signedInUser.email})
            </span>
          </Button>
          <Button
            variant="secondary"
            size="lg"
            className="w-full"
            onClick={async () => {
              await signOut({ stay: true });
              setMode("choose");
            }}
          >
            Use another account
          </Button>
        </div>
      </AccountLayout>
    );
  }

  const afterSignIn = async () => {
    acceptPendingWhenSignedIn();
    await signedIn(queryClient);
  };
  const afterSignUp = async ({
    email,
    signedIn: hasSession,
  }: {
    email: string;
    signedIn: boolean;
  }) => {
    acceptPendingWhenSignedIn();
    if (!hasSession) {
      await navigate({
        to: "/check-email",
        state: { checkEmail: { kind: "verify", email, fromInvite: true } },
      });
      return;
    }
    await signedIn(queryClient);
  };
  const toMagic = (email: string) => {
    acceptPendingWhenSignedIn();
    void navigate({ to: "/check-email", state: { checkEmail: { kind: "magic", email } } });
  };

  // Signed out, email invite.
  if (emailInvite && invite.email) {
    if (lookup.data.newAccountByName && mode === "choose") {
      return (
        <AccountLayout title={title} eyebrow={eyebrow} brandColor={brand}>
          {summary}
          {errorNote}
          <JoinByName email={invite.email} pending={accepting} onJoin={(name) => accept(name)} />
          <p className="mt-6 text-muted-foreground">
            Already have an account with <Bold>{invite.email}</Bold>?{" "}
            <Button variant="link" onClick={() => setMode("sign-in")}>
              Sign in
            </Button>
          </p>
        </AccountLayout>
      );
    }
    if (lookup.data.accountExists || mode === "sign-in") {
      return (
        <AccountLayout title={title} eyebrow={eyebrow} brandColor={brand}>
          {summary}
          <p className="mb-4 text-muted-foreground">
            Sign in as <Bold>{invite.email}</Bold> to accept.
          </p>
          <SignInForm
            emailEnabled={emailOn}
            lockedEmail={invite.email}
            onSignedIn={afterSignIn}
            onMagicSent={toMagic}
          />
        </AccountLayout>
      );
    }
    return (
      <AccountLayout title={title} eyebrow={eyebrow} brandColor={brand}>
        {summary}
        <p className="mb-4 text-muted-foreground">
          Create an account for <Bold>{invite.email}</Bold> to accept.
        </p>
        <SignUpForm
          button="Create account and join"
          lockedEmail={invite.email}
          inviteToken={token}
          onDone={afterSignUp}
        />
      </AccountLayout>
    );
  }

  // Signed out, link invite.
  if (mode === "sign-in") {
    return (
      <AccountLayout title={title} eyebrow={eyebrow} brandColor={brand}>
        {summary}
        <SignInForm emailEnabled={emailOn} onSignedIn={afterSignIn} onMagicSent={toMagic} />
        <BackToChoice onClick={() => setMode("choose")} />
      </AccountLayout>
    );
  }
  if (mode === "sign-up") {
    return (
      <AccountLayout title={title} eyebrow={eyebrow} brandColor={brand}>
        {summary}
        <SignUpForm button="Create account and join" inviteToken={token} onDone={afterSignUp} />
        <BackToChoice onClick={() => setMode("choose")} />
      </AccountLayout>
    );
  }
  return (
    <AccountLayout title={title} eyebrow={eyebrow} brandColor={brand}>
      {summary}
      <div className="flex flex-col gap-3">
        <Button size="lg" className="w-full" onClick={() => setMode("sign-in")}>
          Sign in to accept
        </Button>
        <Button variant="secondary" size="lg" className="w-full" onClick={() => setMode("sign-up")}>
          Create an account
        </Button>
      </div>
    </AccountLayout>
  );
}

function BackToChoice({ onClick }: { onClick: () => void }) {
  return (
    <p className="mt-6">
      <Button variant="link" className="text-foreground" onClick={onClick}>
        Back
      </Button>
    </p>
  );
}

function JoinByName({
  email,
  pending,
  onJoin,
}: {
  email: string;
  pending: boolean;
  onJoin: (name: string) => Promise<void>;
}) {
  const form = useForm({
    schema: inviteNameSchema,
    initial: { name: "" },
    submit: async ({ name }) => onJoin(name),
  });
  return (
    <form onSubmit={form.onSubmit} noValidate className="flex flex-col gap-4">
      <p className="text-muted-foreground">
        We’ll create your account for <Bold>{email}</Bold>. You can sign in later with a link we
        email you, or set a password in your profile.
      </p>
      <TextField
        label="Your name"
        autoComplete="name"
        value={form.values.name}
        onChange={(e) => form.set("name", e.target.value)}
        onBlur={() => form.touch("name")}
        error={form.errors.name}
      />
      {form.formError ? (
        <Note tone="error" role="alert">
          {form.formError}
        </Note>
      ) : null}
      <Button
        type="submit"
        size="lg"
        className="mt-1 w-full"
        pending={pending || form.submitting}
        pendingLabel="Joining…"
      >
        Join
      </Button>
    </form>
  );
}
