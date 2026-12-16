import { fromBody, type MentionModel, toBody } from "@overmark/shared/mention-ranges";
import type { Comment, Reply } from "@overmark/shared/types";
import { useQuery } from "@tanstack/react-query";
import { useParams } from "@tanstack/react-router";
import {
  ArrowLeft,
  Check,
  ChevronDown,
  ImageOff,
  Link2,
  MoreHorizontal,
  Pencil,
  RotateCcw,
  Trash2,
  UserRound,
  X,
} from "lucide-react";
import { type ReactNode, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { Button } from "#components/button";
import { ConfirmDialog } from "#components/confirm-dialog";
import { FieldMessage } from "#components/field-message";
import { IconButton } from "#components/icon-button";
import { PersonAvatar } from "#components/person-avatar";
import { ErrorBlock, Skeleton } from "#components/states";
import { Time } from "#components/time";
import { useToast } from "#components/toast";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "#components/ui/dropdown-menu";
import { Empty, EmptyDescription, EmptyHeader } from "#components/ui/empty";
import { cn } from "#lib/utils";
import { isFailure } from "../api/client";
import { projectQuery, useSignedInMe } from "../api/queries/me";
import { alternateOrigin, openOnSiteUrl } from "../lib/open-on-site";
import { siteOrigin } from "../lib/snippet";
import { AccessContext, useOrgAccess, useWriteProps } from "../shell/billing-access";
import { Body, Name, PrincipalAvatar } from "./Body";
import { Composer } from "./Composer";
import { ContextCard, type OpenOnSite, PageLine } from "./ContextCard";
import { MentionInput } from "./MentionInput";
import { PersonPicker } from "./Picker";
import { useContextSide, useLayout } from "./SplitView";
import { StatusMarker } from "./StatusMarker";
import { STATUS_WORDS, STATUSES } from "./text";
import { usePeople } from "./use-people";
import { type PendingReply, type ThreadState, useThread } from "./use-thread";

// The thread pane: a 48 px toolbar with controls from the API's answers only (`canManage`,
// `following`, `project.can.comment`), the page line, the context, the comment, replies oldest
// first, pending replies with Retry and Discard, and the reply card at the bottom. From 1280 px
// in the wide layout the context (quote, screenshot, values, console) is a 300–320 px panel on
// the right and scrolls on its own; below that it follows the comment's message, before the
// replies (review O-3: the message first on a phone and at 1100 px).

export interface ThreadProps {
  commentId: string;
  /** Close (×) on narrow widths and in the inbox; back on phones. */
  onClose?: () => void;
  /** Phone: a back button with this label instead of ×. */
  backLabel?: string;
  /** After the thread was deleted or turned out not to exist. */
  onGone: () => void;
}

export function Thread({ commentId, onClose, backLabel, onGone }: ThreadProps) {
  const toast = useToast();
  const t = useThread(commentId, (reason) => {
    // Someone else deleted it meanwhile: say so instead of silently emptying the pane (L8).
    if (reason === "missing") toast("This no longer exists.");
    onGone();
  });
  const uid = useSignedInMe().user.id;
  const projectId = t.comment?.projectId ?? "";
  const project = useQuery({ ...projectQuery(uid, projectId), enabled: Boolean(uid && projectId) });
  const access = useOrgAccess(project.data?.project.organizationId);
  const scroller = useRef<HTMLDivElement>(null);
  const heading = useId();
  const layout = useLayout();
  const side = useContextSide(layout);
  // On a phone the thread replaces the list and its h1, so the thread's heading is the page's
  // h1 there (review N11, axe page-has-heading-one).
  const Heading = layout === "phone" ? "h1" : "h2";
  // The project's name on the page line only where the panel bar does not already show it.
  const inProject = Boolean((useParams({ strict: false }) as { projectId?: string }).projectId);
  // Which entry has its inline editor open ("comment", "reply:<id>" or none): the header's Edit
  // and the entries' own menus both set it.
  const [editing, setEditing] = useState<string | null>(null);
  // "Remove screenshot…" from the header menu or the viewer: one confirmation for both.
  const [confirmShot, setConfirmShot] = useState(false);
  const [shotError, setShotError] = useState<string | null>(null);
  const askRemoveShot = () => {
    setShotError(null);
    setConfirmShot(true);
  };

  // A new thread starts at the top (§6.5).
  // biome-ignore lint/correctness/useExhaustiveDependencies: on thread change only
  useEffect(() => {
    scroller.current?.scrollTo({ top: 0 });
  }, [commentId]);

  if (t.query.isError && isFailure(t.query.error) && t.query.error.status === 404) {
    return (
      <ThreadFrame onClose={onClose} backLabel={backLabel}>
        <Empty>
          <EmptyHeader>
            <EmptyDescription>This comment doesn’t exist or you can’t see it.</EmptyDescription>
          </EmptyHeader>
        </Empty>
      </ThreadFrame>
    );
  }
  // 403: access, not the connection, is the problem; trying again will not help (review N8).
  if (t.query.isError && isFailure(t.query.error) && t.query.error.status === 403) {
    return (
      <ThreadFrame onClose={onClose} backLabel={backLabel}>
        <Empty role="alert">
          <EmptyHeader>
            <EmptyDescription>
              You don’t have access to this thread. Ask an admin of the project.
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      </ThreadFrame>
    );
  }
  const failedLoad = t.query.isError && !t.query.data;
  if (failedLoad && !t.comment) {
    return (
      <ThreadFrame onClose={onClose} backLabel={backLabel}>
        <ErrorBlock
          onRetry={() => void t.query.refetch()}
          error={t.query.error}
          retrying={t.query.isFetching}
          inline
        />
      </ThreadFrame>
    );
  }
  const c = t.comment;
  if (!c) {
    return (
      <ThreadFrame onClose={onClose} backLabel={backLabel}>
        <ThreadSkeleton />
      </ThreadFrame>
    );
  }
  const allowed = project.data?.project.allowedDomains ?? [];
  const firstOrigin = allowed[0] && !allowed[0].includes("*") ? safeOrigin(allowed[0]) : null;
  const canComment = project.data?.can.comment ?? false;
  const controlError = t.errors.status ?? t.errors.assign ?? t.errors.follow;
  const link = openOnSiteUrl(c.url, c.id);
  const other = alternateOrigin(allowed, c.urlOrigin);
  const otherLink = other ? openOnSiteUrl(c.url, c.id, other) : null;
  const openOnSite: OpenOnSite | null = link
    ? { link, other: other && otherLink ? { href: otherLink, origin: other } : null }
    : null;

  const pageLine = (
    <PageLine
      comment={c}
      project={inProject ? null : (project.data?.project.name ?? null)}
      firstOrigin={firstOrigin}
      openOnSite={openOnSite}
    />
  );

  return (
    <AccessContext.Provider value={access}>
      <ThreadFrame
        onClose={onClose}
        backLabel={backLabel}
        header={
          <ThreadHeader
            c={c}
            t={t}
            onEdit={() => setEditing("comment")}
            onDeleted={() => toast("Comment deleted")}
            onRemoveScreenshot={askRemoveShot}
          />
        }
      >
        {controlError ? (
          <div className="px-4 pt-2 sm:px-6" role="alert">
            <FieldMessage>{controlError}</FieldMessage>
          </div>
        ) : null}
        <div
          className={cn(
            "flex min-h-0 min-w-0 flex-1 flex-col in-data-thread-screen:flex-[1_0_auto]",
            side &&
              "grid grid-cols-[minmax(0,1fr)_300px] grid-rows-[minmax(0,1fr)] min-[1440px]:grid-cols-[minmax(0,1fr)_320px]",
          )}
        >
          <div className="flex min-h-0 min-w-0 flex-1 flex-col in-data-thread-screen:flex-[1_0_auto]">
            <div
              ref={scroller}
              data-thread-scroll=""
              className="relative flex min-h-0 min-w-0 flex-1 flex-col gap-5 overflow-y-auto overscroll-contain px-4 pt-4 pb-6 sm:px-6 sm:pt-5 *:max-w-[680px] in-data-thread-screen:flex-[1_0_auto] in-data-thread-screen:overflow-visible"
            >
              {side ? pageLine : null}
              <article aria-labelledby={heading} className="flex flex-col gap-5">
                <Heading id={heading} className="sr-only">
                  Comment by {c.author.name}
                </Heading>
                <Entry
                  item={c}
                  replyId={null}
                  t={t}
                  projectId={c.projectId}
                  editing={editing === "comment"}
                  onEditing={(on) => setEditing(on ? "comment" : null)}
                />
                {side ? null : (
                  // Below 1280 px the message comes first, then the page and its context, so a
                  // thread with a screenshot shows the comment on the first screen (review O-3).
                  <div data-thread-context-inline="" className="flex min-w-0 flex-col gap-5">
                    {pageLine}
                    <ContextCard
                      comment={c}
                      onRemoveScreenshot={c.canManage && c.screenshot ? askRemoveShot : undefined}
                    />
                  </div>
                )}
                {failedLoad ? (
                  <ErrorBlock
                    onRetry={() => void t.query.refetch()}
                    error={t.query.error}
                    retrying={t.query.isFetching}
                    inline
                  />
                ) : t.replies === null ? (
                  <div className="flex flex-col gap-3 pl-8" aria-busy="true">
                    <span className="sr-only">Loading replies</span>
                    <Skeleton className="h-4 w-2/3" />
                    <Skeleton className="h-4 w-1/2" />
                  </div>
                ) : t.replies.length || t.pending.length ? (
                  <ol aria-label="Replies" className="m-0 flex list-none flex-col gap-4 p-0">
                    {t.replies.map((r) => (
                      <li key={r.id}>
                        <Entry
                          item={r}
                          replyId={r.id}
                          t={t}
                          projectId={c.projectId}
                          editing={editing === `reply:${r.id}`}
                          onEditing={(on) => setEditing(on ? `reply:${r.id}` : null)}
                        />
                      </li>
                    ))}
                    {t.pending.map((p) => (
                      <li key={p.id}>
                        <PendingRow p={p} t={t} />
                      </li>
                    ))}
                  </ol>
                ) : null}
              </article>
            </div>
            {canComment && !failedLoad ? (
              <div className="flex-none bg-background px-4 pt-2 pb-[calc(12px+env(safe-area-inset-bottom))] sm:px-6 sm:pb-4 in-data-thread-screen:sticky in-data-thread-screen:bottom-0">
                <div className="max-w-[680px]">
                  <Composer
                    key={commentId}
                    threadId={commentId}
                    projectId={c.projectId}
                    onSend={(model, body) => t.reply(model, body)}
                  />
                </div>
              </div>
            ) : null}
          </div>
          {side ? (
            // The context panel: its own scroller beside the messages.
            <div
              data-thread-context=""
              className="relative flex min-h-0 min-w-0 flex-col gap-6 overflow-y-auto overscroll-contain border-l border-border px-5 pt-5 pb-6"
            >
              <ContextCard
                comment={c}
                side
                onRemoveScreenshot={c.canManage && c.screenshot ? askRemoveShot : undefined}
              />
            </div>
          ) : null}
        </div>
        <ConfirmDialog
          open={confirmShot}
          onClose={() => setConfirmShot(false)}
          title="Remove the screenshot?"
          confirmLabel="Remove screenshot"
          pending={Boolean(t.busy.screenshot)}
          error={shotError}
          fallbackFocus={() =>
            scroller.current
              ?.closest("[data-thread]")
              ?.querySelector<HTMLElement>("[aria-label='More actions']")
          }
          onConfirm={async () => {
            const message = await t.removeScreenshot();
            if (message) setShotError(message);
            else {
              setConfirmShot(false);
              toast("Screenshot removed");
            }
          }}
        >
          It’s deleted for everyone. The comment stays. This can’t be undone.
        </ConfirmDialog>
      </ThreadFrame>
    </AccessContext.Provider>
  );
}

function safeOrigin(entry: string): string | null {
  try {
    return new URL(siteOrigin(entry)).origin;
  } catch {
    return null;
  }
}

function ThreadFrame({
  children,
  header,
  onClose,
  backLabel,
}: {
  children: ReactNode;
  header?: ReactNode;
  onClose?: () => void;
  backLabel?: string;
}) {
  return (
    <div data-thread="" className="flex min-h-0 min-w-0 flex-1 flex-col">
      {/* One 48 px toolbar; on phones it starts with the back button. */}
      <div className="flex min-h-12 flex-none items-center gap-2 border-b border-border px-4 py-1.5 sm:px-6 max-sm:pl-1.5">
        {onClose && backLabel ? (
          <IconButton label={backLabel} icon={ArrowLeft} onClick={onClose} className="flex-none" />
        ) : null}
        <div className="flex min-w-0 flex-1 items-center gap-1.5">{header}</div>
        {onClose && !backLabel ? (
          <IconButton label="Close thread" icon={X} onClick={onClose} className="ml-auto" />
        ) : null}
      </div>
      {children}
    </div>
  );
}

function ThreadSkeleton() {
  return (
    <div className="flex flex-col gap-5 px-4 pt-4 sm:px-6 sm:pt-5" aria-busy="true">
      <span className="sr-only">Loading</span>
      <Skeleton className="my-0.5 h-3 w-1/2 max-w-[320px]" />
      <div className="flex max-w-[680px] flex-col gap-1.5">
        <div className="flex h-8 items-center gap-2">
          <Skeleton className="size-6 rounded-full" />
          <Skeleton className="h-3.5 w-32" />
        </div>
        <Skeleton className="ml-8 h-3.5 w-5/6" />
        <Skeleton className="mt-1 ml-8 h-3.5 w-2/3" />
      </div>
    </div>
  );
}

function ThreadHeader({
  c,
  t,
  onEdit,
  onDeleted,
  onRemoveScreenshot,
}: {
  c: Comment;
  t: ThreadState;
  onEdit: () => void;
  onDeleted: () => void;
  onRemoveScreenshot: () => void;
}) {
  const writeProps = useWriteProps();
  const toast = useToast();
  const [confirm, setConfirm] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const replies = c.replyCount;
  // Edit opens a text field: the menu must not hand focus back to its trigger when it closes, or
  // the editor's autofocus is undone and the next keys run list shortcuts (review B1).
  const editChosen = useRef(false);
  // ...and it closes without its exit animation. Until that animation ends the closed menu keeps
  // focus on its item and hides the rest of the page from assistive technology; on a busy
  // machine that drew no frame for seconds (CI run 44741916968), keys typed into the new editor
  // in that time went to the dead menu instead.
  const [closeAtOnce, setCloseAtOnce] = useState(false);

  return (
    <>
      {c.canManage ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              className="-ml-2 flex-none gap-1.5 px-2"
              aria-label={`Status: ${STATUS_WORDS[c.status]}, change`}
              {...writeProps}
              aria-busy={t.busy.status || undefined}
            >
              <StatusMarker status={c.status} labelled={false} />
              <span className="max-sm:sr-only">{STATUS_WORDS[c.status]}</span>
              <ChevronDown strokeWidth={1.5} aria-hidden="true" className="text-faint" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" aria-label="Status" aria-labelledby={undefined}>
            <DropdownMenuRadioGroup value={c.status}>
              {STATUSES.map((s) => (
                <DropdownMenuRadioItem key={s} value={s} onSelect={() => t.setStatus(s)}>
                  <StatusMarker status={s} labelled={false} />
                  {STATUS_WORDS[s]}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      ) : (
        <span
          data-slot="status"
          className="inline-flex h-8 flex-none items-center gap-1.5 text-control"
        >
          <StatusMarker status={c.status} labelled={false} />
          {STATUS_WORDS[c.status]}
        </span>
      )}
      {c.canManage ? (
        <Button
          variant={c.status === "resolved" ? "secondary" : "resolve"}
          className="flex-none"
          {...writeProps}
          onClick={() => t.setStatus(c.status === "resolved" ? "open" : "resolved")}
        >
          {c.status === "resolved" ? (
            <RotateCcw strokeWidth={1.5} aria-hidden="true" />
          ) : (
            <Check strokeWidth={1.5} aria-hidden="true" />
          )}
          {c.status === "resolved" ? "Reopen" : "Resolve"}
        </Button>
      ) : null}
      <span className="min-w-0 flex-1" />
      {c.canManage ? <AssigneeControl c={c} t={t} /> : null}
      <DropdownMenu
        onOpenChange={(open) => {
          if (open) setCloseAtOnce(false);
        }}
      >
        <DropdownMenuTrigger asChild>
          <IconButton label="More actions" icon={MoreHorizontal} className="flex-none" />
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="end"
          aria-label="More actions"
          aria-labelledby={undefined}
          className={closeAtOnce ? "animate-none!" : undefined}
          onCloseAutoFocus={(e) => {
            if (!editChosen.current) return;
            editChosen.current = false;
            e.preventDefault();
            focusEditor(null, "Edit comment");
          }}
        >
          {c.following !== null ? (
            <DropdownMenuCheckboxItem
              {...(!c.following ? writeProps : {})}
              checked={c.following}
              aria-busy={t.busy.follow || undefined}
              onSelect={() => t.setFollow(!c.following)}
            >
              Follow thread
            </DropdownMenuCheckboxItem>
          ) : null}
          <DropdownMenuItem
            onSelect={async () => {
              try {
                await navigator.clipboard.writeText(`${location.origin}/c/${c.id}`);
                toast("Link copied");
              } catch {
                toast("Couldn’t copy the link.");
              }
            }}
          >
            <Link2 strokeWidth={1.5} aria-hidden="true" />
            Copy link
          </DropdownMenuItem>
          {c.canManage ? (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                {...writeProps}
                onSelect={() => {
                  editChosen.current = true;
                  setCloseAtOnce(true);
                  onEdit();
                }}
              >
                <Pencil strokeWidth={1.5} aria-hidden="true" />
                Edit
              </DropdownMenuItem>
              {c.screenshot ? (
                <DropdownMenuItem onSelect={onRemoveScreenshot}>
                  <ImageOff strokeWidth={1.5} aria-hidden="true" />
                  Remove screenshot…
                </DropdownMenuItem>
              ) : null}
              <DropdownMenuItem
                variant="destructive"
                onSelect={() => {
                  setDeleteError(null);
                  setConfirm(true);
                }}
              >
                <Trash2 strokeWidth={1.5} aria-hidden="true" />
                Delete
              </DropdownMenuItem>
            </>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>
      <ConfirmDialog
        open={confirm}
        onClose={() => setConfirm(false)}
        title={
          replies > 0
            ? `Delete this comment and its ${replies === 1 ? "reply" : `${replies} replies`}?`
            : "Delete this comment?"
        }
        confirmLabel="Delete comment"
        pending={Boolean(t.busy.comment)}
        error={deleteError}
        onConfirm={async () => {
          const message = await t.remove(null);
          if (message) setDeleteError(message);
          else {
            setConfirm(false);
            onDeleted();
          }
        }}
      >
        It’s removed for everyone, on the site and here. This can’t be undone.
      </ConfirmDialog>
    </>
  );
}

function AssigneeControl({ c, t }: { c: Comment; t: ThreadState }) {
  const writeProps = useWriteProps();
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(false);
  const { people, loading } = usePeople(c.projectId, "user", q, open);
  const options = [
    ...(c.assignee ? [{ value: "", label: "Unassign", fixed: true }] : []),
    ...people.map((p) => ({ value: p.id, label: p.name, chip: p.staff ? "Team" : null })),
  ];
  return (
    <PersonPicker
      label="Assign to"
      align="end"
      value={c.assignee?.id ?? null}
      options={options}
      loading={loading}
      onQuery={setQ}
      onOpenChange={setOpen}
      onChoose={(o) => t.assign(o.value ? { id: o.value, name: o.label } : null)}
    >
      <Button
        variant="ghost"
        className={cn(
          "max-w-[220px] min-w-10 px-2 coarse:min-w-11",
          c.assignee ? "flex-initial" : "flex-none",
        )}
        aria-label={c.assignee ? `Assigned to ${c.assignee.name}, change` : "Assign"}
        {...writeProps}
        aria-busy={t.busy.assign || undefined}
      >
        {c.assignee ? (
          <PersonAvatar name={c.assignee.name} seed={c.assignee.id} size="xs" />
        ) : (
          <UserRound strokeWidth={1.5} aria-hidden="true" />
        )}
        <span className="name min-w-0 max-sm:sr-only" dir="auto" title={c.assignee?.name}>
          {c.assignee?.name ?? "Assign"}
        </span>
      </Button>
    </PersonPicker>
  );
}

/**
 * Puts focus in the inline editor named `label` inside the thread, at the end of its text, once
 * it is drawn (it mounts in the same commit as the menu closes, or the next one).
 */
function focusEditor(from: HTMLElement | null, label: string) {
  const find = () =>
    (from?.closest("[data-thread]") ?? document).querySelector<HTMLTextAreaElement>(
      `textarea[aria-label="${label}"]`,
    );
  const go = (tries: number) => {
    const el = find();
    if (el) {
      el.focus({ preventScroll: true });
      el.setSelectionRange(el.value.length, el.value.length);
    } else if (tries > 0) requestAnimationFrame(() => go(tries - 1));
  };
  go(10);
}

function Edited({ item }: { item: Comment | Reply }) {
  if (!item.editedAt) return null;
  const other =
    item.editedBy &&
    (item.editedBy.type !== item.author.type || item.editedBy.id !== item.author.id);
  return (
    <span
      className="text-meta text-muted-foreground"
      title={other ? `Edited by ${item.editedBy?.name}` : undefined}
    >
      (edited)
    </span>
  );
}

function Entry({
  item,
  replyId,
  t,
  projectId,
  editing,
  onEditing,
}: {
  item: Comment | Reply;
  replyId: string | null;
  t: ThreadState;
  projectId: string;
  /** The inline editor is open (state kept by `Thread`). */
  editing: boolean;
  onEditing: (on: boolean) => void;
}) {
  const writeProps = useWriteProps();
  const key = replyId ? (`reply:${replyId}` as const) : ("comment" as const);
  const [draft, setDraft] = useState<MentionModel | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const errorId = useId();
  const root = useRef<HTMLDivElement>(null);
  const wasEditing = useRef(false);
  const editChosen = useRef(false);
  // As in the header's menu: Edit closes the menu without its exit animation (review B1).
  const [closeAtOnce, setCloseAtOnce] = useState(false);
  // Opening: a fresh draft from the saved body. Closing (Escape, Cancel, Save): focus goes back
  // to the entry's menu button, or the thread's "More actions" for the comment (review L7),
  // instead of dropping to <body> with the editor.
  // biome-ignore lint/correctness/useExhaustiveDependencies: on open and close only
  useLayoutEffect(() => {
    if (editing && !wasEditing.current) {
      setDraft(fromBody(item.body, item.mentions));
      setMessage(null);
    } else if (!editing && wasEditing.current) {
      const inside = root.current?.contains(document.activeElement) ?? false;
      const lost = inside || document.activeElement === document.body;
      if (lost) {
        const pane = root.current?.closest("[data-thread]");
        const target = replyId
          ? root.current?.querySelector<HTMLElement>("[data-entry-menu]")
          : pane?.querySelector<HTMLElement>("[aria-label='More actions']");
        target?.focus({ preventScroll: true });
      }
    }
    wasEditing.current = editing;
  }, [editing]);
  const mode = editing && draft ? "edit" : "view";
  const setMode = (m: "view" | "edit") => onEditing(m === "edit");
  const busy = Boolean(t.busy[key]);
  const valid = draft !== null && draft.text.trim() !== "";

  const save = async () => {
    if (!draft || !valid || busy) return;
    const msg = await t.edit(replyId, toBody(draft));
    if (msg) setMessage(msg);
    else setMode("view");
  };

  return (
    <div
      ref={root}
      className="group/entry flex min-w-0 flex-col gap-1"
      data-editing={mode === "edit" || undefined}
    >
      <div className="flex min-h-8 min-w-0 items-center gap-2">
        <PrincipalAvatar who={item.author} />
        <Name who={item.author} className="text-control" />
        <Time iso={item.createdAt} className="flex-none text-meta text-muted-foreground" />
        <Edited item={item} />
        <span className="min-w-0 flex-1" />
        {replyId && item.canManage && mode === "view" ? (
          <DropdownMenu
            onOpenChange={(open) => {
              if (open) setCloseAtOnce(false);
            }}
          >
            <DropdownMenuTrigger asChild>
              <IconButton
                label="Reply actions"
                icon={MoreHorizontal}
                data-entry-menu=""
                className="-my-1 fine:text-faint fine:group-hover/entry:text-foreground fine:group-focus-within/entry:text-foreground fine:aria-expanded:text-foreground [&_svg]:text-current!"
              />
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="end"
              aria-label="Reply actions"
              aria-labelledby={undefined}
              className={closeAtOnce ? "animate-none!" : undefined}
              onCloseAutoFocus={(e) => {
                if (!editChosen.current) return;
                editChosen.current = false;
                e.preventDefault();
                focusEditor(root.current, "Edit reply");
              }}
            >
              <DropdownMenuItem
                {...writeProps}
                onSelect={() => {
                  editChosen.current = true;
                  setCloseAtOnce(true);
                  onEditing(true);
                }}
              >
                <Pencil strokeWidth={1.5} aria-hidden="true" />
                Edit
              </DropdownMenuItem>
              <DropdownMenuItem
                variant="destructive"
                onSelect={() => {
                  setDeleteError(null);
                  setConfirm(true);
                }}
              >
                <Trash2 strokeWidth={1.5} aria-hidden="true" />
                Delete
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
      </div>
      {mode === "edit" && draft ? (
        <form
          className="flex flex-col gap-2 pl-8"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <MentionInput
            projectId={projectId}
            model={draft}
            onChange={setDraft}
            onSubmit={() => void save()}
            label={replyId ? "Edit reply" : "Edit comment"}
            minRows={2}
            maxRows={12}
            autoFocus
            invalid={Boolean(message)}
            describedBy={message ? errorId : undefined}
            onEscape={() => setMode("view")}
          />
          {message ? (
            <div role="alert">
              <FieldMessage id={errorId}>{message}</FieldMessage>
            </div>
          ) : null}
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setMode("view")}>
              Cancel
            </Button>
            <Button type="submit" pending={busy} disabled={!valid} {...writeProps}>
              Save
            </Button>
          </div>
        </form>
      ) : (
        <Body body={item.body} mentions={item.mentions} className="pl-8" />
      )}
      {replyId ? (
        <ConfirmDialog
          open={confirm}
          onClose={() => setConfirm(false)}
          title="Delete this reply?"
          confirmLabel="Delete reply"
          pending={busy}
          error={deleteError}
          onConfirm={async () => {
            const msg = await t.remove(replyId);
            if (msg) setDeleteError(msg);
            else setConfirm(false);
          }}
        >
          It’s removed for everyone. This can’t be undone.
        </ConfirmDialog>
      ) : null}
    </div>
  );
}

function PendingRow({ p, t }: { p: PendingReply; t: ThreadState }) {
  const writeProps = useWriteProps();
  const me = useSignedInMe();
  return (
    <div className="flex min-w-0 flex-col gap-1" data-state={p.state}>
      <div className="flex min-h-8 min-w-0 items-center gap-2">
        <PersonAvatar name={me.user.name} seed={me.user.id} size="sm" />
        <span className="name min-w-0 text-control" dir="auto" title={me.user.name}>
          {me.user.name}
        </span>
        {p.state === "sending" ? (
          <span className="text-meta text-muted-foreground">Sending…</span>
        ) : null}
      </div>
      <Body
        body={p.body}
        mentions={p.model.mentions.map((m) => m.person)}
        className={cn("pl-8", p.state === "sending" && "text-muted-foreground")}
      />
      {p.state === "failed" ? (
        <div className="flex flex-wrap items-center gap-2 pl-8" role="alert">
          <FieldMessage>Not sent · {p.error}</FieldMessage>
          <Button variant="secondary" size="sm" {...writeProps} onClick={() => t.retryReply(p.id)}>
            Retry
          </Button>
          <Button variant="ghost" size="sm" onClick={() => t.discardReply(p.id)}>
            Discard
          </Button>
        </div>
      ) : null}
    </div>
  );
}
