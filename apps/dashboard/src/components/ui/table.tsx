import type * as React from "react";
import { cn } from "#lib/utils";

// Table: `framed` puts it in a card (shadow-1, radius 10) with 16 px cell insets; unframed tables
// keep flush edges. Header 36 px, 12 px muted sentence case; rows 44 px (52 px with an avatar,
// set by the caller), hairline rules, no zebra; numbers right-aligned and tabular by the caller.

function Table({
  className,
  framed,
  ...props
}: React.ComponentProps<"table"> & { framed?: boolean }) {
  return (
    <div
      data-slot="table-container"
      data-framed={framed || undefined}
      className={cn(
        "group/table relative w-full overflow-x-auto",
        framed && "rounded-lg bg-background shadow-1",
      )}
    >
      <table
        data-slot="table"
        className={cn("w-full caption-bottom text-body", className)}
        {...props}
      />
    </div>
  );
}

function TableHeader({ className, ...props }: React.ComponentProps<"thead">) {
  return (
    <thead
      data-slot="table-header"
      className={cn("[&_tr]:border-b [&_tr]:hover:bg-transparent", className)}
      {...props}
    />
  );
}

function TableBody({ className, ...props }: React.ComponentProps<"tbody">) {
  return (
    <tbody
      data-slot="table-body"
      className={cn("[&_tr:last-child]:border-0", className)}
      {...props}
    />
  );
}

function TableFooter({ className, ...props }: React.ComponentProps<"tfoot">) {
  return (
    <tfoot
      data-slot="table-footer"
      className={cn("border-t bg-muted font-medium [&>tr]:last:border-b-0", className)}
      {...props}
    />
  );
}

function TableRow({ className, ...props }: React.ComponentProps<"tr">) {
  return (
    <tr
      data-slot="table-row"
      className={cn("border-b border-border data-[state=selected]:bg-accent", className)}
      {...props}
    />
  );
}

function TableHead({ className, ...props }: React.ComponentProps<"th">) {
  return (
    <th
      data-slot="table-head"
      className={cn(
        "h-9 px-3 text-left align-middle text-meta font-normal whitespace-nowrap text-muted-foreground first:pl-0 last:pr-0 group-data-framed/table:first:pl-4 group-data-framed/table:last:pr-4",
        className,
      )}
      {...props}
    />
  );
}

function TableCell({ className, ...props }: React.ComponentProps<"td">) {
  return (
    <td
      data-slot="table-cell"
      className={cn(
        "h-11 px-3 py-2 align-middle first:pl-0 last:pr-0 group-data-framed/table:first:pl-4 group-data-framed/table:last:pr-4",
        className,
      )}
      {...props}
    />
  );
}

function TableCaption({ className, ...props }: React.ComponentProps<"caption">) {
  return (
    <caption
      data-slot="table-caption"
      className={cn("mt-4 text-body text-muted-foreground", className)}
      {...props}
    />
  );
}

export { Table, TableBody, TableCaption, TableCell, TableFooter, TableHead, TableHeader, TableRow };
