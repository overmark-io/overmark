import { compactTime, fullDate, relativeTime } from "#lib/time";
import { cn } from "#lib/utils";

/**
 * Relative time with the full date in `title` and for screen readers (dashboard design §2.6,
 * §9.13); tabular figures so a column of times lines up (code review N5).
 */
export function Time({
  iso,
  className,
  compact,
}: {
  iso: string;
  className?: string;
  /** "4m" instead of "4 minutes ago" (list rows, review S2). */
  compact?: boolean;
}) {
  const full = fullDate(iso);
  return (
    <time dateTime={iso} title={full} className={cn("tabular-nums", className)}>
      <span aria-hidden="true">{compact ? compactTime(iso) : relativeTime(iso)}</span>
      <span className="sr-only">{full}</span>
    </time>
  );
}
