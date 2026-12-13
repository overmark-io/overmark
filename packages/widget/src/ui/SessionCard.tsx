import type { ComponentChildren } from "preact";
import { useLayoutEffect, useRef, useState } from "preact/hooks";
import type { SessionSlice } from "../app/state";
import { useStore } from "../core/store";
import * as S from "../core/strings";
import { useApp } from "./context";
import { IconAlert, IconClose, IconExternal, IconSignIn, Spinner } from "./icons";

// The session card (widget design §4.1): what someone without a working session sees after an
// explicit trigger. One card per state; `dialog`, non-modal, focus moves into it on open.

function Card({
  title,
  children,
  focusFirst = false,
}: {
  title: string;
  children: ComponentChildren;
  /** Focus the first field instead of the card itself. */
  focusFirst?: boolean;
}) {
  const app = useApp();
  const ref = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const field = focusFirst ? el.querySelector<HTMLElement>("input") : null;
    (field ?? el).focus({ preventScroll: true });
  }, [title]);
  return (
    <section
      ref={ref}
      class="card surface"
      role="dialog"
      aria-modal="false"
      aria-labelledby="om-card-title"
      tabIndex={-1}
    >
      <span class="grab" aria-hidden="true" />
      <div class="card-head">
        <h2 class="card-title" id="om-card-title">
          {title}
        </h2>
      </div>
      <button
        type="button"
        class="btn icon-only card-close"
        aria-label={S.close}
        onClick={() => app.hide()}
      >
        <IconClose />
      </button>
      {children}
    </section>
  );
}

function SignInButton({ primary }: { primary: boolean }) {
  const { store, connector } = useApp();
  const connect = useStore(store, (s) => s.session.connect);
  const busy = connect.state !== "idle";
  return (
    <div class="card-actions">
      <button
        type="button"
        class={`btn block ${primary ? "primary" : "secondary"}`}
        aria-busy={busy || undefined}
        onClick={() => (busy ? undefined : connector.start())}
      >
        {busy ? <Spinner /> : <IconSignIn />}
        {S.signIn}
      </button>
      {connect.state === "waiting" && (
        <p class="card-status" role="status">
          {S.popupWaiting}
        </p>
      )}
      {connect.error && (
        <p class="card-error" role="alert">
          <IconAlert />
          {connect.error}
        </p>
      )}
    </div>
  );
}

function JoinForm({ invite }: { invite: NonNullable<SessionSlice["invite"]> }) {
  const { session } = useApp();
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [lead, inviterText, project] = S.invitedBy(invite.inviter, invite.project);
  const input = useRef<HTMLInputElement>(null);
  const submit = async (e: Event) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    // The field's own value: state may lag one render behind the last keystroke.
    const message = await session.join(input.current?.value ?? name);
    setBusy(false);
    setError(message);
  };
  return (
    <Card title={S.invitedTitle} focusFirst>
      <p class="card-body">
        <span>
          {invite.inviter ? (
            <strong class="user-text" dir="auto">
              {lead}
            </strong>
          ) : null}
          {inviterText}
          <strong class="user-text" dir="auto">
            {project}
          </strong>
        </span>
      </p>
      <form class="card-form" onSubmit={submit} noValidate>
        <label class="field">
          <span class="field-label">{S.yourName}</span>
          <input
            ref={input}
            class="input"
            name="name"
            autocomplete="name"
            maxLength={80}
            value={name}
            aria-invalid={!!error || undefined}
            aria-describedby={error ? "om-name-error" : undefined}
            onInput={(e) => {
              setName((e.target as HTMLInputElement).value);
              if (error) setError(null);
            }}
          />
          {error && (
            <span class="field-error" id="om-name-error">
              <IconAlert />
              {error}
            </span>
          )}
        </label>
        <button type="submit" class="btn primary block" aria-busy={busy || undefined}>
          {busy && <Spinner />}
          {S.start}
        </button>
      </form>
    </Card>
  );
}

export function SessionCard() {
  const app = useApp();
  const { store } = app;
  const s = useStore(store, (st) => st.session);

  if (s.deadInvite && s.status !== "signedIn") {
    return (
      <Card title={S.deadInviteTitle}>
        <p class="card-body">{S.deadInvite}</p>
        {s.status === "askInvite" && <SignInButton primary={false} />}
      </Card>
    );
  }

  switch (s.status) {
    case "loading":
      return null;
    case "unavailable": {
      const u = s.unavailable;
      if (u?.reason === "origin") {
        const [a, origin, b] = S.originNotAllowed(u.origin);
        return (
          <Card title={S.unavailableTitle}>
            <p class="card-body">
              <span>
                {a}
                <strong class="code">{origin}</strong>
                {b}
              </span>
            </p>
          </Card>
        );
      }
      if (u?.reason === "frame") {
        return (
          <Card title={S.unavailableTitle}>
            <p class="card-body">{S.embeddedFrame}</p>
          </Card>
        );
      }
      return (
        <Card title={S.cantReach}>
          <p class="card-body">{S.cantReachBody}</p>
          <button type="button" class="btn primary block" onClick={() => app.open()}>
            {S.retry}
          </button>
        </Card>
      );
    }
    case "needName":
      return s.invite ? <JoinForm invite={s.invite} /> : null;
    case "inviteNeedsAccount":
      return (
        <Card title={S.accountInviteTitle}>
          <p class="card-body">{S.accountInvite}</p>
          <div class="card-actions">
            {s.invite && (
              <a
                class="btn block secondary"
                href={`${app.base}/invite#${s.invite.token}`}
                target="_blank"
                rel="noopener noreferrer"
              >
                {S.openInvite}
                <IconExternal />
              </a>
            )}
          </div>
          <SignInButton primary />
        </Card>
      );
    case "askInvite":
      return (
        <Card title={S.askInviteTitle}>
          <p class="card-body">{S.askInvite}</p>
          <SignInButton primary={false} />
        </Card>
      );
    case "ended":
      return (
        <Card title={S.endedTitle}>
          <p class="card-body">{S.ended}</p>
          <SignInButton primary />
        </Card>
      );
    default:
      return null;
  }
}
