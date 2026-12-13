import type { ComponentProps } from "react";
import { Table } from "#components/ui/table";
import { cn } from "#lib/utils";

// A table framed in a card that becomes stacked rows under 640 px: the header row hides, each row
// is a block inside the card with 16 px insets, and each cell shows its `data-label` before the
// value (key–value pairs). The first cell is the row's title; a cell with `data-action` sits top
// right.

export function ResponsiveTable({
  className,
  framed = true,
  ...props
}: ComponentProps<typeof Table>) {
  return (
    <Table
      framed={framed}
      className={cn(
        framed && "max-sm:[&_tr]:px-4 max-sm:[&_td[data-action]]:right-2",
        "max-sm:block max-sm:[&_tbody]:block max-sm:[&_thead]:sr-only",
        // The action cell sits in the card's top-right corner, inside the row (never past it,
        // so the table never scrolls sideways when its menu takes focus).
        "max-sm:[&_tr]:relative max-sm:[&_tr]:flex max-sm:[&_tr]:flex-col max-sm:[&_tr]:gap-1 max-sm:[&_tr]:py-3",
        "max-sm:[&_td]:h-auto max-sm:[&_td]:p-0 max-sm:[&_td:first-child]:pr-12 max-sm:[&_td:first-child]:font-medium",
        "max-sm:[&_td[data-label]]:flex max-sm:[&_td[data-label]]:gap-2 max-sm:[&_td[data-label]]:text-meta",
        "max-sm:[&_td[data-label]]:before:w-24 max-sm:[&_td[data-label]]:before:flex-none max-sm:[&_td[data-label]]:before:text-muted-foreground max-sm:[&_td[data-label]]:before:content-[attr(data-label)]",
        "max-sm:[&_td[data-action]]:absolute max-sm:[&_td[data-action]]:top-1.5 max-sm:[&_td[data-action]]:right-0 max-sm:[&_td[data-action]]:w-auto!",
        className,
      )}
      {...props}
    />
  );
}
