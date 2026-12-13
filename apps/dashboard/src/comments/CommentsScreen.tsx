import type { Comment } from "@overmark/shared/types";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useParams, useSearch } from "@tanstack/react-router";
import { ArrowUp } from "lucide-react";
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "#components/button";
import { ErrorBlock } from "#components/states";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader } from "#components/ui/empty";
import { cn } from "#lib/utils";
import { keys } from "../api/keys";
import { commentsQuery, countsQuery } from "../api/queries/comments";
import { useSignedInMe } from "../api/queries/me";
import {
  type CommentsSearch,
  DEFAULT_STATUS,
  hasFilters,
  listQuery,
  parseCommentsSearch,
} from "../lib/search";
import { useProject } from "../project/project-context";
import { CommentRow, ROWS_CLASS, RowsSkeleton } from "./CommentRow";
import { EmptyPane } from "./EmptyPane";
import { CountsBar, FilterBar, useSetSearch } from "./Filters";
import { useListKeys } from "./list-keys";
import { SplitView, useLayout } from "./SplitView";
import { Thread } from "./Thread";

// The comments of a project: counts, filters in the URL, rows with cursor paging ("Load more"),
// the thread beside the list on desktop, as a sheet on tablets and as its own screen on phones.
// New threads that arrive at the top while the person has scrolled down show a "New comments"
// pill instead of moving the list.

// Dialogs load on first use (restyle design §11): the `?` help is not part of the first paint.
const ShortcutsDialog = lazy(() =>
  import("./ShortcutsDialog").then((m) => ({ default: m.ShortcutsDialog })),
);

export function CommentsScreen() {
  const { projectId, commentId } = useParams({ strict: false }) as {
    projectId: string;
    commentId?: string;
  };
  // The route's parsed search only (§2.2): a raw key never reaches the API (review M5).
  const raw = useSearch({ strict: false }) as Record<string, unknown>;
  const search = useMemo(() => parseCommentsSearch(raw), [raw]);
  const navigate = useNavigate();
  const layout = useLayout();
  const { data: project } = useProject();
  const uid = useSignedInMe().user.id;
  const qc = useQueryClient();
  const setSearch = useSetSearch(projectId);
  const list = useInfiniteQuery(commentsQuery(uid, projectId, search));
  const counts = useQuery(countsQuery(uid, projectId));
  const searchRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  // null until first opened; then kept mounted so its exit animation plays.
  const [help, setHelp] = useState<boolean | null>(null);

  const items = useMemo(() => {
    const seen = new Set<string>();
    const out: Comment[] = [];
    for (const page of list.data?.pages ?? []) {
      for (const c of page.items) {
        if (seen.has(c.id)) continue;
        seen.add(c.id);
        out.push(c);
      }
    }
    return out;
  }, [list.data]);

  // The filtered person's name from the rows (every row has them as author or assignee).
  const rowNames = useMemo(() => {
    const author = search.author
      ? (items.find((c) => `${c.author.type}:${c.author.id}` === search.author)?.author.name ??
        null)
      : null;
    const assignee = search.assignee
      ? (items.find((c) => c.assignee?.id === search.assignee)?.assignee?.name ?? null)
      : null;
    return { author, assignee };
  }, [items, search.author, search.assignee]);

  // "New comments": the first id changed while the list is scrolled away from its top.
  const scroller = useRef<HTMLDivElement>(null);
  const firstId = useRef<string | null>(null);
  const [fresh, setFresh] = useState(false);
  useEffect(() => {
    const top = items[0]?.id ?? null;
    if (firstId.current && top && top !== firstId.current) {
      const scrolled =
        layout === "wide" ? (scroller.current?.scrollTop ?? 0) > 80 : window.scrollY > 200;
      if (scrolled) setFresh(true);
    }
    firstId.current = top;
  }, [items, layout]);

  const queryKey = JSON.stringify(listQuery(search));
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new filter starts a new list
  useEffect(() => {
    firstId.current = null;
    setFresh(false);
  }, [queryKey]);

  const toThread = useCallback(
    (id: string, replace = false) =>
      navigate({
        to: "/p/$projectId/comments/$commentId",
        params: { projectId, commentId: id },
        search: (prev: CommentsSearch) => prev,
        replace,
      }),
    [navigate, projectId],
  );
  const closeThread = useCallback(
    () =>
      navigate({
        to: "/p/$projectId/comments",
        params: { projectId },
        search: (prev: CommentsSearch) => prev,
      }),
    [navigate, projectId],
  );

  // The row is already in the list: focus it now, not a frame later, so a "/" pressed straight
  // after j/k is not undone by a late focus (review H2).
  const focusRow = (id: string) =>
    listRef.current
      ?.querySelector<HTMLElement>(`li[data-id="${CSS.escape(id)}"] [data-row]`)
      ?.focus({ preventScroll: false });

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
      if (layout === "wide") void toThread(next.id, Boolean(commentId));
      focusRow(next.id);
    },
    focusSearch: () => searchRef.current?.focus(),
    escape: () => {
      if (commentId && layout !== "wide") void closeThread();
    },
    help: () => setHelp(true),
  });

  const status = search.status ?? DEFAULT_STATUS;
  const filtered = hasFilters(search);
  const statusWords = status
    .split(",")
    .map((s) => (s === "open" ? "open" : s === "in_progress" ? "in-progress" : "resolved"));

  const wide = layout === "wide";
  const listPane = (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="flex flex-none flex-col gap-2.5 border-b border-border p-3 sm:max-lg:px-6">
        <h1 tabIndex={-1} className="sr-only">
          Comments
        </h1>
        <CountsBar
          counts={counts.data}
          status={status}
          onStatus={(s) => setSearch({ status: s })}
        />
        <FilterBar
          projectId={projectId}
          search={search}
          searchRef={searchRef}
          rowNames={rowNames}
        />
      </div>
      {/* Every scroller is positioned, so the visually hidden spans inside it are clipped by it
          instead of stretching the page (review H3). */}
      <div
        ref={scroller}
        className={cn(wide && "relative min-h-0 flex-1 overflow-y-auto overscroll-contain")}
      >
        {fresh ? (
          <div className="sticky top-2 z-(--z-sticky) flex justify-center">
            <Button
              className="shadow-2"
              onClick={() => {
                setFresh(false);
                if (wide) scroller.current?.scrollTo({ top: 0 });
                else window.scrollTo({ top: 0 });
                void qc.invalidateQueries({ queryKey: keys.comments(uid, projectId) });
              }}
            >
              <ArrowUp strokeWidth={1.5} aria-hidden="true" />
              New comments
            </Button>
          </div>
        ) : null}
        {list.isPending ? (
          <RowsSkeleton />
        ) : list.isError && !items.length ? (
          <ErrorBlock
            onRetry={() => void list.refetch()}
            error={list.error}
            retrying={list.isFetching}
          />
        ) : items.length === 0 ? (
          filtered ? (
            <Empty>
              <EmptyHeader>
                <EmptyDescription>No comments match these filters.</EmptyDescription>
              </EmptyHeader>
              <EmptyContent>
                <Button
                  variant="secondary"
                  onClick={() =>
                    setSearch({
                      q: undefined,
                      page: undefined,
                      assignee: undefined,
                      author: undefined,
                    })
                  }
                >
                  Clear filters
                </Button>
              </EmptyContent>
            </Empty>
          ) : (
            <Empty>
              <EmptyHeader>
                <EmptyDescription>
                  {`No ${statusWords.length === 3 ? "" : `${statusWords.join(" or ")} `}comments. Comments appear here when people leave them on your site.`}
                </EmptyDescription>
              </EmptyHeader>
              {project.can.settings ? (
                <EmptyContent>
                  <Button variant="secondary" asChild>
                    <Link to="/p/$projectId/install" params={{ projectId }}>
                      Install the widget
                    </Link>
                  </Button>
                </EmptyContent>
              ) : null}
            </Empty>
          )
        ) : (
          <>
            <ul ref={listRef} className={ROWS_CLASS} aria-label="Comments">
              {items.map((c) => (
                <CommentRow
                  key={c.id}
                  comment={c}
                  selected={c.id === commentId}
                  hidePath={Boolean(search.page)}
                  link={{
                    to: "/p/$projectId/comments/$commentId",
                    params: { projectId, commentId: c.id },
                    search: (prev: CommentsSearch) => prev,
                    resetScroll: false,
                  }}
                />
              ))}
            </ul>
            <div className="flex flex-col items-center gap-2 px-4 pt-2 pb-5">
              <p className="text-meta text-faint tabular-nums" aria-live="polite">
                Showing {items.length.toLocaleString()}
              </p>
              {list.hasNextPage ? (
                <Button
                  variant="secondary"
                  pending={list.isFetchingNextPage}
                  pendingLabel="Loading…"
                  onClick={() => void list.fetchNextPage()}
                >
                  Load more
                </Button>
              ) : null}
              {list.isFetchNextPageError ? (
                <p className="text-meta text-destructive" role="alert">
                  Couldn’t load more. Try again.
                </p>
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
        onClose={() => void closeThread()}
        empty={<EmptyPane text="Select a comment to read it." />}
        thread={
          commentId ? (
            <Thread
              key={commentId}
              commentId={commentId}
              onClose={layout === "wide" ? undefined : () => void closeThread()}
              backLabel={layout === "phone" ? "Comments" : undefined}
              onGone={() => void closeThread()}
            />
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
