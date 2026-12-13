import type { CommentStatus } from "@overmark/shared/types";
import { cn } from "#lib/utils";
import { STATUS_WORDS } from "./text";

// The status marker (dashboard design §9.2, §9.6): the widget's pin shape, filled for open,
// half-filled for in progress, with a check for resolved. Never colour alone: the glyph differs
// and the marker carries its word as `aria-label` (or is hidden next to the visible word).

const FILL: Record<CommentStatus, string> = {
  open: "fill-status-open",
  in_progress: "fill-status-progress",
  resolved: "fill-status-resolved",
};

export function StatusMarker({
  status,
  size = 14,
  labelled = true,
  className,
}: {
  status: CommentStatus;
  size?: number;
  /** False when the word is visible next to it. */
  labelled?: boolean;
  className?: string;
}) {
  const svg = (
    <svg
      data-slot="status-marker"
      className={cn("flex-none forced-color-adjust-none", className)}
      width={size}
      height={size}
      viewBox="0 0 14 14"
      focusable="false"
      aria-hidden="true"
    >
      <path
        className={FILL[status]}
        d="M7 .75a6.25 6.25 0 0 1 0 12.5H2.25a1.5 1.5 0 0 1-1.5-1.5V7A6.25 6.25 0 0 1 7 .75z"
      />
      {status === "in_progress" ? (
        <path className="fill-on-status" d="M7 3.25a3.75 3.75 0 0 1 0 7.5z" />
      ) : status === "resolved" ? (
        <path
          className="stroke-on-status"
          d="m4.6 7.2 1.7 1.7 3.2-3.4"
          fill="none"
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      ) : null}
    </svg>
  );
  if (!labelled) return svg;
  return (
    <span role="img" aria-label={STATUS_WORDS[status]} className="inline-flex flex-none">
      {svg}
    </span>
  );
}
