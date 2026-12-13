import type { Comment } from "@overmark/shared/types";
import { Link, type LinkProps } from "@tanstack/react-router";
import { Camera, MessageSquare } from "lucide-react";
import type { ReactNode, Ref } from "react";
import { Skeleton } from "#components/states";
import { Time } from "#components/time";
import { Badge } from "#components/ui/badge";
import { relativeTime } from "#lib/time";
import { cn } from "#lib/utils";
import { requestThreadFocus } from "./SplitView";
import { StatusMarker } from "./StatusMarker";
import { kindWord, plainBody, STATUS_WORDS } from "./text";

// One thread in a list: a link to the thread, so middle-click, copy link and screen readers work.
// A 56 px row inset 8 px in the list, radius 7 (`rounded-md`): the status glyph, the first line
// of the comment on one line (unread 500 in ink, read 400 muted), then one meta line; hover is
// the muted fill, the open row the accent fill. The visual parts are hidden from assistive
// technology; one visually hidden sentence is the link's text. The meta line gives way path
// first, then project and assignee; the author keeps up to 45 % and the time is compact ("4m").
// The row menu (inbox) sits in its own grid column, outside the link, shown
// on hover or focus on fine pointers and always on touch.

export function rowLabel(c: Comment): string {
  const kind = kindWord(c.author.type);
  const body = plainBody(c.body, c.mentions).replace(/\s+/g, " ").trim();
  const replies = c.replyCount === 1 ? "1 reply" : `${c.replyCount} replies`;
  return [
    `${STATUS_WORDS[c.status]} comment by ${c.author.name}`,
    kind ? `, ${kind.toLowerCase()}` : "",
    `, ${relativeTime(c.createdAt)}`,
    `, ${replies}`,
    c.screenshot ? ", has a screenshot" : "",
    c.unread ? ", unread" : "",
    `: ${body.slice(0, 80)}`,
  ].join("");
}

/** The element that takes focus when Enter opens an already open row (§9.12). */
export const THREAD_PANE = "[data-thread-pane]";

export interface CommentRowProps {
  comment: Comment;
  link: LinkProps;
  selected: boolean;
  /**
   * The project name on the meta line (inbox, when the person has more than one project). It
   * replaces the page path there: a 400 px row cannot hold both (review S4).
   */
  project?: string | null;
  /** Hide the page path (the list is filtered to one page, S9). */
  hidePath?: boolean;
  /**
   * The row menu, in its own column. `null` keeps the column empty so every row of a list that
   * has menus lines up; `undefined` gives the link the whole width.
   */
  aside?: ReactNode;
  onFocus?: () => void;
  ref?: Ref<HTMLAnchorElement>;
}

export function CommentRow({
  comment: c,
  link,
  selected,
  project,
  hidePath,
  aside,
  onFocus,
  ref,
}: CommentRowProps) {
  const preview = plainBody(c.body, c.mentions);
  const kind = kindWord(c.author.type);
  const withAside = aside !== undefined;
  return (
    <li
      className={cn(
        "group/row relative grid rounded-md transition-[background-color] duration-(--dur-1)",
        // The menu has its own column on touch; on fine pointers it overlays the row's end on
        // hover or focus, so the meta line keeps the full width.
        withAside ? "grid-cols-1 coarse:grid-cols-[minmax(0,1fr)_44px]" : "grid-cols-1",
        selected ? "bg-accent" : "fine:hover:bg-muted fine:has-[button:focus-visible]:bg-muted",
      )}
      data-selected={selected || undefined}
      data-id={c.id}
    >
      <Link
        {...link}
        ref={ref}
        className={cn(
          "grid min-h-14 min-w-0 grid-cols-[16px_minmax(0,1fr)] content-center gap-x-3 gap-y-0.5 rounded-md py-2.5 pl-3 text-foreground no-underline outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
          withAside ? "pr-3 coarse:pr-1" : "pr-3",
        )}
        aria-current={selected ? "true" : undefined}
        onFocus={onFocus}
        onKeyDown={(e) => {
          // Opened from the keyboard: the thread pane takes focus once it shows (review H2).
          if (e.key !== "Enter" || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
          if (selected) {
            document.querySelector<HTMLElement>(THREAD_PANE)?.focus({ preventScroll: true });
          } else requestThreadFocus();
        }}
        data-row
      >
        <span className="sr-only">{rowLabel(c)}</span>
        <StatusMarker status={c.status} size={16} labelled={false} className="mt-px" />
        <span aria-hidden="true" className="flex min-w-0 items-center gap-2">
          <span
            className={cn(
              "min-w-0 flex-1 truncate text-control [unicode-bidi:isolate]",
              c.unread ? "text-foreground" : "font-normal text-muted-foreground",
            )}
            dir="auto"
          >
            {preview}
          </span>
          {c.unread ? (
            <span className="unread-dot size-1.5 flex-none rounded-full bg-unread" />
          ) : null}
        </span>
        <span
          aria-hidden="true"
          className="col-start-2 flex min-w-0 items-center gap-1.5 text-meta text-muted-foreground"
        >
          <span className="name max-w-[45%] flex-none" dir="auto" title={c.author.name}>
            {c.author.name}
          </span>
          {kind ? (
            <Badge variant="outline" className="h-4 flex-none px-1">
              {kind}
            </Badge>
          ) : null}
          <span className="text-faint">·</span>
          <Time iso={c.createdAt} compact className="flex-none" />
          {project ? (
            <>
              <span className="text-faint">·</span>
              <span className="name min-w-0 shrink-[2]" dir="auto" title={project}>
                {project}
              </span>
            </>
          ) : null}
          {!hidePath && !project ? (
            <>
              <span className="text-faint">·</span>
              <span className="name min-w-0 shrink-[4] font-mono text-code" title={c.urlPath}>
                {c.urlPath}
              </span>
            </>
          ) : null}
          {c.assignee ? (
            <span className="name min-w-0 max-w-[40%] shrink" dir="auto" title={c.assignee.name}>
              → {c.assignee.name}
            </span>
          ) : null}
          <span className="min-w-0 flex-1" />
          {c.screenshot ? (
            <Camera data-has-screenshot="" size={14} strokeWidth={1.5} className="flex-none" />
          ) : null}
          {c.replyCount > 0 ? (
            <span className="inline-flex flex-none items-center gap-1 tabular-nums">
              <MessageSquare size={14} strokeWidth={1.5} />
              {c.replyCount}
            </span>
          ) : null}
        </span>
      </Link>
      {withAside ? (
        <div className="flex items-center justify-center fine:pointer-events-none fine:absolute fine:inset-y-0 fine:right-0 fine:rounded-r-[8px] fine:bg-inherit fine:pr-1 fine:pl-2 fine:opacity-0 fine:transition-opacity fine:duration-(--dur-1) fine:group-hover/row:pointer-events-auto fine:group-hover/row:opacity-100 fine:has-focus-visible:pointer-events-auto fine:has-focus-visible:opacity-100 fine:has-aria-expanded:pointer-events-auto fine:has-aria-expanded:opacity-100">
          {aside}
        </div>
      ) : null}
    </li>
  );
}

/** The list around the rows: 8 px inset, rows 2 px apart. */
export const ROWS_CLASS = "m-0 flex list-none flex-col gap-0.5 p-2";

/** Rows in the shape of `CommentRow` while a list loads. */
export function RowsSkeleton({ rows = 6 }: { rows?: number }) {
  return (
    <div className="flex flex-col gap-0.5 p-2" aria-busy="true">
      <span className="sr-only">Loading</span>
      {Array.from({ length: rows }, (_, i) => `sk-${i}`).map((k) => (
        <div
          key={k}
          className="grid min-h-14 grid-cols-[16px_minmax(0,1fr)] content-center gap-x-3 gap-y-0.5 py-2.5 pr-3 pl-3"
        >
          <Skeleton className="mt-px size-4 rounded-full" />
          <Skeleton className="my-[3px] h-3 w-11/12" />
          <Skeleton className="col-start-2 my-0.5 h-3 w-40" />
        </div>
      ))}
    </div>
  );
}
