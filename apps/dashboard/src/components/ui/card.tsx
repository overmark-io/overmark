import type * as React from "react";
import { cn } from "#lib/utils";

// Card: the panel colour on a ring shadow (shadow-1), radius 10; one depth cue, never a border as
// well. `CardHeader` holds a 14/500 title, a 12 px muted line and an action slot; `CardRows`
// divides its children by hairlines (settings rows, list rows).

function Card({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="card"
      className={cn("flex flex-col rounded-lg bg-card text-card-foreground shadow-1", className)}
      {...props}
    />
  );
}

function CardHeader({
  className,
  title,
  description,
  action,
  children,
  ...props
}: Omit<React.ComponentProps<"div">, "title"> & {
  title?: React.ReactNode;
  description?: React.ReactNode;
  action?: React.ReactNode;
}) {
  return (
    <div
      data-slot="card-header"
      className={cn("flex items-start justify-between gap-3 px-4 pt-4 pb-3", className)}
      {...props}
    >
      <div className="flex min-w-0 flex-col gap-0.5">
        {title ? <h3 className="text-heading">{title}</h3> : null}
        {description ? <p className="text-meta text-muted-foreground">{description}</p> : null}
        {children}
      </div>
      {action ? <div className="flex flex-none items-center gap-2">{action}</div> : null}
    </div>
  );
}

function CardRows({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="card-rows"
      className={cn("flex flex-col divide-y divide-border", className)}
      {...props}
    />
  );
}

function CardContent({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="card-content" className={cn("px-4 py-3", className)} {...props} />;
}

function CardFooter({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="card-footer"
      className={cn(
        "flex items-center justify-end gap-2 border-t border-border px-4 py-3",
        className,
      )}
      {...props}
    />
  );
}

export { Card, CardContent, CardFooter, CardHeader, CardRows };
