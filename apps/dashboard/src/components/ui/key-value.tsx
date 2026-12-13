import type * as React from "react";
import { cn } from "#lib/utils";

// A key–value grid: a 96 px label column in 13 px muted text, values in ink, for the thread's
// context and the webhook detail. Under 640 px a label sits above its value when `stack` is set.

function KeyValue({
  className,
  stack,
  ...props
}: React.ComponentProps<"dl"> & { stack?: boolean }) {
  return (
    <dl
      data-slot="key-value"
      className={cn(
        "grid grid-cols-[96px_minmax(0,1fr)] gap-x-3 gap-y-2 text-body",
        stack && "max-sm:grid-cols-1 max-sm:gap-y-0.5 max-sm:[&>dd]:mb-2",
        className,
      )}
      {...props}
    />
  );
}

function KeyValueItem({
  label,
  children,
  className,
}: {
  label: React.ReactNode;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <>
      <dt className="min-w-0 text-muted-foreground">{label}</dt>
      <dd className={cn("m-0 min-w-0 text-foreground [overflow-wrap:anywhere]", className)}>
        {children}
      </dd>
    </>
  );
}

export { KeyValue, KeyValueItem };
