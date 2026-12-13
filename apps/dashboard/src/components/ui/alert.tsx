import { cva, type VariantProps } from "class-variance-authority";
import type * as React from "react";
import { cn } from "#lib/utils";

// Notice: info, warning, destructive, success as a soft fill with no border, radius 10, the 16 px
// icon in the tone's colour, 13 px text in ink. The role is the caller's (status or alert), so a
// plain note is not announced.

const alertVariants = cva(
  "relative grid w-full gap-0.5 rounded-lg px-3 py-2.5 text-left text-body text-foreground has-[>svg]:grid-cols-[16px_1fr] has-[>svg]:gap-x-2.5 *:[svg]:row-span-2 *:[svg]:mt-0.5 *:[svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        info: "bg-brand-soft *:[svg]:text-brand",
        warning: "bg-warn-soft *:[svg]:text-warn-strong",
        destructive: "bg-danger-soft *:[svg]:text-destructive",
        success: "bg-ok-soft *:[svg]:text-ok",
      },
    },
    defaultVariants: { variant: "info" },
  },
);

function Alert({
  className,
  variant,
  ...props
}: React.ComponentProps<"div"> & VariantProps<typeof alertVariants>) {
  return <div data-slot="alert" className={cn(alertVariants({ variant }), className)} {...props} />;
}

function AlertTitle({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="alert-title"
      className={cn("font-medium group-has-[>svg]/alert:col-start-2", className)}
      {...props}
    />
  );
}

function AlertDescription({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="alert-description"
      className={cn("min-w-0 text-body [&_p:not(:last-child)]:mb-2", className)}
      {...props}
    />
  );
}

export { Alert, AlertDescription, AlertTitle };
