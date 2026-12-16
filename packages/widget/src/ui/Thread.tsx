import type { Comment, CommentStatus, Person, Reply, Screenshot } from "@overmark/shared";
import { emptyModel, fromBody, type MentionModel, toBody } from "@overmark/shared/mention-ranges";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import type { PendingReply } from "../app/state";
import { useStore } from "../core/store";
import * as S from "../core/strings";
import { cleanMultiLine } from "../core/text";
import { jumpTarget, versionOf } from "../core/url";
import { Author, Avatar, Body, ErrorLine, markerOf, Time } from "./Body";
import { useApp } from "./context";
import {
  IconAlert,
  IconBell,
  IconCheck,
  IconChevronDown,
  IconClose,
  IconMore,
  IconSend,
  IconUser,
  Spinner,
} from "./icons";
import { MentionInput } from "./MentionInput";
import { MenuButton, MenuItem } from "./Menu";
import { ErrorState } from "./Panel";
import { onEscape, usePart } from "./part";

// The thread popover (widget design §7, §10.4): beside its pin, or docked to the panel, or a
// bottom sheet on narrow screens. Every control comes from fields of the API's answers.

const STATUSES: CommentStatus[] = ["open", "in_progress", "resolved"];

/** Cancel and one action, right aligned (editor, delete confirmation). */
function Actions({
  label,
  cls,
  busy,
  disabled,
  focus,
  onYes,
  onNo,
}: {
  label: string;
  cls: string;
  busy: boolean;
  disabled?: boolean;
  focus?: boolean;
  onYes?(): void;
  onNo(): void;
}) {
  return (
    <div class="row-actions">
      <button type="button" class="btn" onClick={onNo}>
        {S.cancel}
      </button>
      <button
        ref={focus ? (el) => el?.focus() : undefined}
        type={onYes ? "button" : "submit"}
        class={`btn ${cls}`}
        aria-disabled={disabled || undefined}
        aria-busy={busy || undefined}
        onClick={onYes}
      >
        {busy && <Spinner />}
        {label}
      </button>
    </div>
  );
}

function Editor({
  initial,
  mentions,
  busy,
  error,
  onSave,
  onCancel,
}: {
  initial: MentionModel;
  mentions: boolean;
  busy: boolean;
  error: string | null;
  onSave(model: MentionModel): void;
  onCancel(): void;
}) {
  const [model, setModel] = useState(initial);
  const valid = cleanMultiLine(toBody(model), 10_000) !== null;
  return (
    <form
      class="editor"
      onSubmit={(e) => {
        e.preventDefault();
        if (valid) onSave(model);
      }}
    >
      <MentionInput
        model={model}
        onChange={setModel}
        onSubmit={() => valid && onSave(model)}
        label={S.edit}
        placeholder=""
        minRows={2}
        maxRows={8}
        mentions={mentions}
        autoFocus
        invalid={Boolean(error)}
        onEscape={() => {
          onCancel();
          return true;
        }}
      />
      <ErrorLine text={error} />
      <Actions label={S.save} cls="primary" busy={busy} disabled={!valid} onNo={onCancel} />
    </form>
  );
}

/** ⋯ with Edit and Delete. */
function RowMenu({ onEdit, onDelete }: { onEdit(): void; onDelete(): void }) {
  return (
    <MenuButton
      id="om-row-menu"
      label={S.moreActions}
      class="icon-only row-more"
      face={<IconMore />}
      items={(pick) => (
        <>
          <MenuItem onSelect={pick(onEdit)}>{S.edit}</MenuItem>
          <MenuItem onSelect={pick(onDelete)}>{S.deleteLabel}</MenuItem>
        </>
      )}
    />
  );
}

function Confirm({
  text,
  busy,
  error,
  onYes,
  onNo,
}: {
  text: string;
  busy: boolean;
  error: string | null;
  onYes(): void;
  onNo(): void;
}) {
  return (
    // biome-ignore lint/a11y/useSemanticElements: an inline confirmation, not a form fieldset
    <div class="confirm" role="group" aria-label={text}>
      <p>{text}</p>
      <ErrorLine text={error} />
      <Actions label={S.deleteLabel} cls="danger" busy={busy} focus onYes={onYes} onNo={onNo} />
    </div>
  );
}

function Edited({
  at,
  editedBy,
  author,
}: {
  at: string | null;
  editedBy: Comment["editedBy"];
  author: Comment["author"];
}) {
  if (!at) return null;
  const other = editedBy && (editedBy.type !== author.type || editedBy.id !== author.id);
  return (
    <span class="edited" title={other ? S.editedBy(editedBy.name) : undefined}>
      {S.edited}
    </span>
  );
}

/** One entry: the comment itself (`replyId` null) or a reply. */
function Entry({
  item,
  replyId,
  extra,
}: {
  item: Comment | Reply;
  replyId: string | null;
  extra?: preact.ComponentChildren;
}) {
  const app = useApp();
  const part = usePart();
  const key = replyId ? `reply:${replyId}` : "comment";
  const busy = useStore(app.store, (s) => Boolean(s.thread.busy[key]));
  const error = useStore(app.store, (s) => s.thread.errors[key] ?? null);
  const canMention = useStore(app.store, (s) => Boolean(s.session.can?.mention));
  const { author: who, body, mentions } = item;
  const [mode, setMode] = useState<"view" | "edit" | "confirm">("view");
  const [attempt, setAttempt] = useState<MentionModel | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  return (
    <article class="entry">
      <div class="entry-head">
        <Avatar name={who.name} />
        <Author who={who} />
        <Time iso={item.createdAt} />
        <Edited at={item.editedAt} editedBy={item.editedBy} author={who} />
        {item.canManage && mode === "view" && (
          <RowMenu
            onEdit={() => {
              setAttempt(null);
              setMessage(null);
              setMode("edit");
            }}
            onDelete={() => {
              setMessage(null);
              setMode("confirm");
            }}
          />
        )}
      </div>
      {mode === "edit" ? (
        <Editor
          initial={attempt ?? fromBody(body, mentions)}
          mentions={canMention}
          busy={busy}
          error={message ?? error}
          onCancel={() => setMode("view")}
          onSave={async (m) => {
            setMode("view");
            const msg = await part.thread.edit(replyId, toBody(m));
            if (msg) {
              // The editor reopens with the attempted text and the message (§7.3).
              setAttempt(m);
              setMessage(msg);
              setMode("edit");
            }
          }}
        />
      ) : (
        <Body body={body} mentions={mentions} />
      )}
      {mode === "confirm" && (
        <Confirm
          text={replyId ? S.confirmDeleteReply : S.confirmDeleteThread}
          busy={busy}
          error={message}
          onNo={() => setMode("view")}
          onYes={async () => {
            const msg = await part.thread.remove(replyId);
            if (msg) setMessage(msg);
            else setMode("view");
          }}
        />
      )}
      {extra}
    </article>
  );
}

function PendingRow({ p }: { p: PendingReply }) {
  const part = usePart();
  const app = useApp();
  const actor = useStore(app.store, (s) => s.session.actor);
  return (
    <article
      class={`entry pending${p.state === "failed" ? " failed" : ""}`}
      aria-busy={p.state === "sending" || undefined}
    >
      <div class="entry-head">
        <Avatar name={actor?.name ?? ""} />
        {actor && <Author who={{ type: actor.type, name: actor.name }} />}
        {p.state === "sending" && <span class="time">{S.sending}</span>}
      </div>
      <p class="body user-text" dir="auto">
        {p.body}
      </p>
      {p.state === "failed" && (
        <div class="not-sent" role="alert">
          <IconAlert />
          <span>
            {S.notSent}
            {p.error ? ` · ${p.error}` : ""}
          </span>
          <button
            type="button"
            class="btn small quiet"
            onClick={() => part.thread.retryReply(p.id)}
          >
            {S.retry}
          </button>
          <button type="button" class="btn small" onClick={() => part.thread.discardReply(p.id)}>
            {S.discard}
          </button>
        </div>
      )}
    </article>
  );
}

function StatusControl({ c, busy, error }: { c: Comment; busy: boolean; error: string | null }) {
  const part = usePart();
  const label = S.status[c.status] ?? c.status;
  // Without the right to change it, "Open" says nothing the pin's colour does not (visual review
  // subtraction list); the other statuses stay as text.
  if (!c.canManage)
    return c.status === "open" ? null : <span class={`status-badge s-${c.status}`}>{label}</span>;
  return (
    <MenuButton
      id="om-status-menu"
      label={S.statusLabel(c.status)}
      class={`status-btn s-${c.status}`}
      busy={busy}
      describedBy={error ? "om-status-error" : undefined}
      face={
        <>
          <span class="dot" aria-hidden="true" />
          {label}
          {busy ? <Spinner /> : <IconChevronDown />}
        </>
      }
      items={(pick) =>
        STATUSES.map((st) => (
          <MenuItem key={st} onSelect={pick(() => part.thread.setStatus(st))}>
            <span class={`dot s-${st}`} aria-hidden="true" />
            <span class="grow">{S.status[st]}</span>
            {st === c.status && <IconCheck />}
          </MenuItem>
        ))
      }
    />
  );
}

function AssignControl({ c, busy }: { c: Comment; busy: boolean }) {
  const part = usePart();
  const [people, setPeople] = useState<Person[] | null>(null);
  const label = c.assignee ? S.assignedTo(c.assignee.name) : S.assign;
  return (
    <MenuButton
      id="om-assign-menu"
      label={label}
      title={label}
      class={`assign-btn${c.assignee ? "" : " icon-only"}`}
      busy={busy}
      onOpen={() => part.people.users().then(setPeople, () => setPeople([]))}
      face={
        <>
          {busy ? <Spinner /> : <IconUser />}
          {c.assignee && (
            <span class="truncate assignee user-text" dir="auto">
              {c.assignee.name}
            </span>
          )}
        </>
      }
      items={(pick) =>
        people === null ? (
          <p class="menu-note">{S.assigneeLoading}</p>
        ) : people.length === 0 ? (
          <p class="menu-note">{S.noAssignees}</p>
        ) : (
          <>
            {c.assignee && (
              <MenuItem onSelect={pick(() => part.thread.assign(null))}>
                <span class="grow">{S.unassign}</span>
              </MenuItem>
            )}
            {people.map((p) => (
              <MenuItem
                key={p.id}
                onSelect={pick(() => part.thread.assign({ id: p.id, name: p.name }))}
              >
                <span class="grow truncate user-text" dir="auto">
                  {p.name}
                </span>
                {c.assignee?.id === p.id && <IconCheck />}
              </MenuItem>
            ))}
          </>
        )
      }
    />
  );
}

function ReplyBox({ draftKey }: { draftKey: string }) {
  const part = usePart();
  const app = useApp();
  const can = useStore(app.store, (s) => s.session.can);
  const [model, setModel] = useState<MentionModel>(() => part.draft(draftKey) ?? emptyModel());
  useEffect(() => part.setDraft(draftKey, model.text ? model : null), [model]);
  const body = cleanMultiLine(toBody(model), 10_000);
  const send = () => {
    if (!body) return;
    part.thread.reply(body);
    setModel(emptyModel());
  };
  return (
    <form
      class="reply-box"
      onSubmit={(e) => {
        e.preventDefault();
        send();
      }}
    >
      <MentionInput
        model={model}
        onChange={setModel}
        onSubmit={send}
        label={S.replyLabel}
        placeholder={S.replyPlaceholder}
        minRows={1}
        maxRows={6}
        mentions={Boolean(can?.mention)}
      />
      <button
        type="submit"
        class="btn primary icon-only send"
        aria-label={S.send}
        aria-disabled={!body || undefined}
      >
        <IconSend />
      </button>
    </form>
  );
}

/** The screenshot under the comment, drawn by the capture chunk (screenshots design §7.2). */
function Thumb({ s, id }: { s: Screenshot; id: string | null }) {
  const part = usePart();
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (ref.current) part.drawThumb(ref.current, s, id);
  }, [s.id, id]);
  return <div class="thumb" ref={ref} />;
}

export function Thread() {
  const app = useApp();
  const part = usePart();
  const { store } = app;
  const t = useStore(store, (s) => s.thread);
  const can = useStore(store, (s) => s.session.can);
  const order = useStore(store, (s) => s.page.order);
  const ref = useRef<HTMLElement>(null);
  const c = t.comment;
  const n = c ? order.indexOf(c.id) + 1 || null : null;

  // Beside its pin, following it in the tracker's pass; docked and narrow layouts are CSS.
  // Placed before focus: the popover is hidden until it has its position.
  useLayoutEffect(() => {
    const id = t.id;
    part.follow("thread", t.docked ? null : ref.current, () =>
      id ? part.tracker.point(id) : null,
    );
    return () => part.follow("thread", null, () => null);
  }, [t.id, t.docked]);

  useLayoutEffect(() => {
    ref.current?.focus({ preventScroll: true });
  }, [t.id]);

  // The newest reply in view once replies arrive.
  const scroller = useRef<HTMLDivElement>(null);
  const count = (t.replies?.length ?? 0) + t.pending.length;
  useEffect(() => {
    const el = scroller.current;
    if (el && t.replies) el.scrollTop = el.scrollHeight;
  }, [count, t.replies !== null]);

  if (!t.id || !c) return null;
  const otherHost = c.urlOrigin !== part.win.location.origin;
  let otherHostName = c.urlOrigin;
  try {
    otherHostName = new URL(c.urlOrigin).host;
  } catch {}
  const marker = markerOf(c.author.type);
  // Another version of this page (other query string): a link to it, re-based on this origin.
  const versionHref = c.exactPage === false ? jumpTarget(c.url, part.win.location.origin) : null;
  const label = S.threadLabel(n, `${c.author.name}${marker ? `, ${marker}` : ""}`);

  return (
    <section
      ref={ref}
      class={`thread layer surface${t.docked ? " docked" : ""}`}
      role="dialog"
      aria-modal="false"
      aria-label={label}
      tabIndex={-1}
      onKeyDown={onEscape(() => part.closeThread())}
    >
      <span class="grab" aria-hidden="true" />
      <div class="thread-head">
        <StatusControl c={c} busy={Boolean(t.busy.status)} error={t.errors.status ?? null} />
        {c.canManage && (
          <button
            type="button"
            class={c.status === "resolved" ? "btn small" : "btn small resolve"}
            aria-busy={t.busy.status || undefined}
            onClick={() => part.thread.setStatus(c.status === "resolved" ? "open" : "resolved")}
          >
            <IconCheck />
            {c.status === "resolved" ? S.reopen : S.resolve}
          </button>
        )}
        <span class="grow" />
        {c.canManage && <AssignControl c={c} busy={Boolean(t.busy.assign)} />}
        {c.following !== null && (
          <button
            type="button"
            class="btn icon-only small"
            aria-label={c.following ? S.unfollow : S.follow}
            title={c.following ? S.unfollow : S.follow}
            aria-pressed={c.following}
            aria-busy={t.busy.follow || undefined}
            onClick={() => !t.busy.follow && part.thread.setFollow(!c.following)}
          >
            {t.busy.follow ? <Spinner /> : <IconBell />}
          </button>
        )}
        <button
          type="button"
          class="btn icon-only small"
          aria-label={S.close}
          onClick={() => part.closeThread()}
        >
          <IconClose />
        </button>
      </div>
      <ErrorLine
        text={t.errors.status ?? t.errors.assign ?? t.errors.follow}
        id="om-status-error"
      />
      <div class="thread-scroll" ref={scroller}>
        <Entry
          item={c}
          replyId={null}
          extra={
            <>
              {c.screenshot && <Thumb s={c.screenshot} id={c.canManage ? c.id : null} />}
              {otherHost && <p class="meta">{S.writtenOn(otherHostName)}</p>}
              {versionHref && (
                <p class="meta">
                  <a href={versionHref}>{S.openVersion(versionOf(c.url))}</a>
                </p>
              )}
            </>
          }
        />
        {t.replies === null && !t.error ? (
          <div class="skeleton-replies" aria-hidden="true">
            <span class="sk sk-line" />
            <span class="sk sk-line short" />
          </div>
        ) : null}
        {t.error && <ErrorState text={t.error} onRetry={() => void part.thread.refresh()} />}
        {(t.replies ?? []).map((r) => (
          <Entry key={r.id} item={r} replyId={r.id} />
        ))}
        {t.pending.map((p) => (
          <PendingRow key={p.id} p={p} />
        ))}
      </div>
      {can?.comment && <ReplyBox key={t.id} draftKey={`thread:${t.id}`} />}
    </section>
  );
}
