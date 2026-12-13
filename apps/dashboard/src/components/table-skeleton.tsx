import { cn } from "#lib/utils";
import { Skeleton } from "./ui/skeleton";

/**
 * A table-shaped skeleton in the same card as the loaded `ResponsiveTable` (code review S7): the
 * 36 px header and rows of the loaded rows' height (44 px, `twoLine` 52 px for a name over an
 * email), and on phones the stacked rows' height (`phoneRow`, in px), so nothing moves when the
 * data arrives.
 */
export function TableSkeleton({
  rows,
  columns,
  twoLine,
  phoneRow = 109,
}: {
  rows: number;
  columns: number;
  twoLine?: boolean;
  phoneRow?: number;
}) {
  const cells = Array.from({ length: columns }, (_, i) => `c${i}`);
  return (
    <div aria-busy="true" className="flex flex-col rounded-lg bg-background px-4 shadow-1">
      <span className="sr-only">Loading</span>
      <div className="flex h-9 items-center gap-6 border-b border-border max-sm:h-0 max-sm:overflow-hidden max-sm:border-0">
        {cells.map((c) => (
          <Skeleton key={c} className="h-3 w-16" />
        ))}
      </div>
      {Array.from({ length: rows }, (_, i) => `r${i}`).map((r) => (
        <div
          key={r}
          // The phone height comes in as a number: one of a few fixed classes.
          className={cn(
            "flex items-center gap-6 border-b border-border last:border-0 max-sm:flex-col max-sm:items-start max-sm:justify-center max-sm:gap-2",
            twoLine ? "h-[53px]" : "h-[45px]",
            PHONE[phoneRow] ?? PHONE[109],
          )}
        >
          {cells.map((c, i) => (
            <div key={c} className={cn(i === 0 && twoLine && "flex flex-col gap-1.5")}>
              <Skeleton
                className={
                  i === 0
                    ? "h-4 w-40"
                    : i < 3
                      ? "h-4 w-20 max-sm:h-3 max-sm:w-48"
                      : "h-4 w-20 max-sm:hidden"
                }
              />
              {i === 0 && twoLine ? <Skeleton className="h-3 w-48 max-sm:hidden" /> : null}
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}

const PHONE: Record<number, string> = {
  69: "max-sm:h-[69px]",
  89: "max-sm:h-[89px]",
  93: "max-sm:h-[93px]",
  109: "max-sm:h-[109px]",
  113: "max-sm:h-[113px]",
  129: "max-sm:h-[129px]",
};
