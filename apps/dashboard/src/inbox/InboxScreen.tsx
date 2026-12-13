import type { InboxList } from "@overmark/shared/types";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useParams, useSearch } from "@tanstack/react-router";
import { CheckCheck } from "lucide-react";
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "#components/button";
import { RowMenu } from "#components/row-menu";
import { ErrorBlock, Skeleton } from "#components/states";
import { SwitchField } from "#components/switch-field";
import { Empty, EmptyDescription, EmptyHeader } from "#components/ui/empty";
import { Tabs, TabsList, TabsTrigger } from "#components/ui/tabs";
import { cn } from "#lib/utils";
import { api } from "../api/client";
import { keys } from "../api/keys";
import { inboxQuery, patchComment } from "../api/queries/comments";
import { inboxCountsQuery, projectsQuery, useSignedInMe } from "../api/queries/me";
import { CommentRow, ROWS_CLASS, RowsSkeleton } from "../comments/CommentRow";
import { EmptyPane } from "../comments/EmptyPane";
import { useListKeys } from "../comments/list-keys";
import { SplitView, useLayout } from "../comments/SplitView";
import { type InboxSearch, parseInboxSearch } from "../lib/search";

// The inbox: Radix Tabs for Mine, Following and Mentions with neutral unread counts, "Unread
// only", the project name on rows only for people in more than one project, opening a thread
// marks it read, a row menu "Mark as read". Each tab's help line is its `title` and, for screen
// readers, the panel's description. Page one is fetched again on focus and whenever the counts
// change.

const TABS: { list: InboxList; label: string; help: string; empty: string }[] = [
  {
    list: "mine",
    label: "Mine",
    help: "Comments you wrote or that are assigned to you.",
    empty: "Comments you write or are assigned will be here.",
  },
  {
    list: "following",
    label: "Following",
    help: "Threads you follow. You follow what you write, reply to, are mentioned in or assigned.",
    empty: "Threads you follow will be here.",
  },
  {
    list: "mentions",
    label: "Mentions",
    help: "Threads where someone mentioned you.",
    empty: "When someone mentions you, it shows up here.",
  },
];

const count = (n: number) => (n >= 100 ? "99+" : String(n));

// Dialogs load on first use (restyle design §11): the `?` help is not part of the first paint.
const ShortcutsDialog = lazy(() =>
  import("../comments/ShortcutsDialog").then((m) => ({ default: m.ShortcutsDialog })),
);

// The thread pane loads with the comments chunk (§2.4): the inbox's first paint needs only rows.
const Thread = lazy(() => import("../comments/Thread").then((m) => ({ default: m.Thread })));

export function InboxScreen() {
  const { commentId } = useParams({ strict: false }) as { commentId?: string };
  // The route's parsed search only (§2.2): a raw key never reaches the API (review M5).
  const raw = useSearch({ strict: false }) as Record<string, unknown>;
  const search = useMemo(() => parseInboxSearch(raw), [raw]);
  const list: InboxList = search.list ?? "mine";
  const unread = search.unread === 1;
  const navigate = useNavigate();
  const layout = useLayout();
  const me = useSignedInMe();
  const uid = me.user.id;
  const qc = useQueryClient();
  const counts = useQuery(inboxCountsQuery(uid));
  const projects = useQuery(projectsQuery(uid, "mine"));
  const query = useInfiniteQuery(inboxQuery(uid, list, unread));
  const listRef = useRef<HTMLUListElement>(null);
  // null until first opened; then kept mounted so its exit animation plays.
  const [help, setHelp] = useState<boolean | null>(null);

  const names = useMemo(() => {
    const m = new Map<string, string>();
    for (const p of me.projects) m.set(p.id, p.name);
    for (const p of projects.data ?? []) m.set(p.id, p.name);
    return m;
  }, [me.projects, projects.data]);

  const items = useMemo(() => {
    const seen = new Set<string>();
    return (query.data?.pages ?? [])
      .flatMap((p) => p.items)
      .filter((c) => {
        if (seen.has(c.id)) return false;
        seen.add(c.id);
        return true;
      });
  }, [query.data]);

  // Page one again when the counts change (another device, a new mention).
  const total = counts.data?.total;
  const lastTotal = useRef(total);
  useEffect(() => {
    if (lastTotal.current !== undefined && total !== undefined && total !== lastTotal.current) {
      void qc.invalidateQueries({ queryKey: keys.inbox(uid) });
    }
    lastTotal.current = total;
  }, [total, qc, uid]);

  const go = (next: Partial<InboxSearch>, thread?: string) =>
    navigate({
      to: thread ? "/inbox/$commentId" : "/inbox",
      params: thread ? { commentId: thread } : {},
      search: (prev: InboxSearch) => {
        const s: InboxSearch = { ...prev, ...next };
        if (!s.list) delete s.list;
        if (!s.unread) delete s.unread;
        return s;
      },
    });

  useListKeys({
    move: (step) => {
      if (!items.length) return;
      const at = commentId ? items.findIndex((c) => c.id === commentId) : -1;
      const focused = (document.activeElement as HTMLElement | null)
        ?.closest("li[data-id]")
        ?.getAttribute("data-id");
      const from = at >= 0 ? at : focused ? items.findIndex((c) => c.id === focused) : -1;
      const next = items[Math.min(Math.max(from + step, 0), items.length - 1)];
      if (!next) return;
      if (layout === "wide") void go({}, next.id);
      // Focused now, not a frame later (review H2): the row is already in the list.
      listRef.current
        ?.querySelector<HTMLElement>(`li[data-id="${CSS.escape(next.id)}"] [data-row]`)
        ?.focus();
    },
    escape: () => {
      if (commentId && layout !== "wide") void go({});
    },
    help: () => setHelp(true),
  });

  const markRead = async (id: string) => {
    patchComment(qc, uid, id, () => ({ unread: false }));
    try {
      await api("POST", `/comments/${id}/read`, { body: {} });
    } catch {
      patchComment(qc, uid, id, () => ({ unread: true }));
    }
    void qc.invalidateQueries({ queryKey: keys.inboxCounts(uid) });
    if (unread) void qc.invalidateQueries({ queryKey: keys.inbox(uid, list, true) });
  };

  const tab = TABS.find((t) => t.list === list) ?? (TABS[0] as (typeof TABS)[number]);
  // The project name only helps someone in more than one project (S9).
  const manyProjects = names.size > 1;
  const wide = layout === "wide";

  const listPane = (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      {/* Inbox list head: the title, the list tabs as pills with their unread counts, and
          "Unread only" on its right; one row from 1024 px, two below. */}
      <div className="flex flex-none flex-col gap-1 border-b border-border px-3 pt-2 pb-1 sm:max-lg:px-6">
        <div className="flex h-10 items-center justify-between gap-3">
          <h1 tabIndex={-1} className="pl-1 text-heading">
            Inbox
          </h1>
          <SwitchField
            label="Unread only"
            checked={unread}
            onCheckedChange={(on) => void go({ unread: on ? 1 : undefined })}
            className="w-auto flex-none [&_label]:gap-2 [&_label]:text-muted-foreground"
          />
        </div>
        <Tabs
          value={list}
          onValueChange={(v) =>
            void go({ list: v === "mine" ? undefined : (v as InboxSearch["list"]) })
          }
          activationMode="automatic"
          className="pb-1"
        >
          <TabsList aria-label="Inbox lists">
            {TABS.map((t) => {
              const n = counts.data?.[t.list] ?? 0;
              return (
                <TabsTrigger
                  key={t.list}
                  value={t.list}
                  id={`inbox-tab-${t.list}`}
                  aria-controls="inbox-panel"
                  title={t.help}
                  aria-label={n > 0 ? `${t.label}, ${count(n)} unread` : t.label}
                  className="gap-1"
                >
                  {t.label}
                  {/* Fixed width, so a count arriving does not move the tabs (code S7). */}
                  <span
                    className={cn(
                      "inline-flex min-w-[22px] justify-start text-meta font-normal text-faint tabular-nums in-data-[state=active]:text-muted-foreground",
                      n > 0 ? "" : "invisible",
                    )}
                    aria-hidden="true"
                  >
                    {count(n)}
                  </span>
                </TabsTrigger>
              );
            })}
          </TabsList>
        </Tabs>
      </div>
      <div
        id="inbox-panel"
        role="tabpanel"
        aria-labelledby={`inbox-tab-${list}`}
        aria-describedby="inbox-help"
        className={cn(wide && "relative min-h-0 flex-1 overflow-y-auto overscroll-contain")}
      >
        <p id="inbox-help" className="sr-only">
          {tab.help}
        </p>
        {query.isPending ? (
          <RowsSkeleton />
        ) : query.isError && !items.length ? (
          <ErrorBlock
            onRetry={() => void query.refetch()}
            error={query.error}
            retrying={query.isFetching}
          />
        ) : items.length === 0 ? (
          <Empty>
            <EmptyHeader>
              <EmptyDescription>{unread ? "You’re all caught up." : tab.empty}</EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <>
            <ul ref={listRef} className={ROWS_CLASS} aria-label={tab.label}>
              {items.map((c) => (
                <CommentRow
                  key={c.id}
                  comment={c}
                  selected={c.id === commentId}
                  project={manyProjects ? (names.get(c.projectId) ?? null) : null}
                  link={{
                    to: "/inbox/$commentId",
                    params: { commentId: c.id },
                    search: (prev: InboxSearch) => prev,
                    resetScroll: false,
                  }}
                  aside={
                    c.unread ? (
                      <RowMenu label="Thread actions">
                        {({ DropdownMenuItem }) => (
                          <DropdownMenuItem onSelect={() => void markRead(c.id)}>
                            <CheckCheck strokeWidth={1.5} aria-hidden="true" />
                            Mark as read
                          </DropdownMenuItem>
                        )}
                      </RowMenu>
                    ) : null
                  }
                />
              ))}
            </ul>
            <div className="flex flex-col items-center gap-2 px-4 pt-2 pb-5">
              <p className="text-meta text-faint tabular-nums">
                Showing {items.length.toLocaleString()}
              </p>
              {query.hasNextPage ? (
                <Button
                  variant="secondary"
                  pending={query.isFetchingNextPage}
                  pendingLabel="Loading…"
                  onClick={() => void query.fetchNextPage()}
                >
                  Load more
                </Button>
              ) : null}
            </div>
          </>
        )}
      </div>
    </div>
  );

  return (
    <>
      <SplitView
        layout={layout}
        list={listPane}
        open={Boolean(commentId)}
        onClose={() => void go({})}
        empty={<EmptyPane text="Select a thread to read it." />}
        thread={
          commentId ? (
            <Suspense fallback={<ThreadLoading />}>
              <Thread
                key={commentId}
                commentId={commentId}
                onClose={() => void go({})}
                backLabel={layout === "phone" ? "Inbox" : undefined}
                onGone={() => void go({})}
              />
            </Suspense>
          ) : null
        }
      />
      {help !== null ? (
        <Suspense fallback={null}>
          <ShortcutsDialog open={help} onClose={() => setHelp(false)} />
        </Suspense>
      ) : null}
    </>
  );
}

function ThreadLoading() {
  return (
    // The thread's own frame while its chunk loads: the 48 px toolbar with 32 px controls, then
    // the page line and the first message, in the sizes the thread draws.
    <div className="flex min-h-0 flex-1 flex-col" aria-busy="true">
      <span className="sr-only">Loading</span>
      <div className="flex min-h-12 flex-none items-center gap-2 border-b border-border px-4 sm:px-6">
        <Skeleton className="h-8 w-20" />
        <Skeleton className="h-8 w-24" />
      </div>
      <div className="flex flex-col gap-5 px-4 pt-4 sm:px-6 sm:pt-5">
        <Skeleton className="my-0.5 h-3 w-1/2 max-w-[320px]" />
        <div className="flex max-w-[680px] flex-col gap-1.5">
          <div className="flex h-8 items-center gap-2">
            <Skeleton className="size-6 rounded-full" />
            <Skeleton className="h-3.5 w-32" />
          </div>
          <Skeleton className="ml-8 h-3.5 w-5/6" />
        </div>
      </div>
    </div>
  );
}
