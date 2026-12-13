import { cva, type VariantProps } from "class-variance-authority";
import { Slot } from "radix-ui";
import type * as React from "react";
import { cn } from "#lib/utils";

// Badge: 20 px, radius 5, 11/16 at 500 (12 px for neutral counts), tones as text on their soft
// tint; outline for "Guest"/"API key", brand for "You", warning for "Instance admin", destructive
// for errors. Icons 12 px.

const badgeVariants = cva(
  "inline-flex h-5 w-fit min-w-[18px] shrink-0 items-center justify-center gap-1 overflow-hidden rounded-sm px-1.5 text-[11px] leading-4 font-medium tracking-normal whitespace-nowrap tabular-nums [&>svg]:pointer-events-none [&>svg]:size-3",
  {
    variants: {
      variant: {
        neutral: "bg-muted text-[12px] text-foreground",
        outline: "text-muted-foreground shadow-[inset_0_0_0_1px_var(--border)]",
        brand: "bg-brand-soft text-brand",
        warning: "bg-warn-soft text-warn-strong",
        success: "bg-ok-soft text-ok",
        destructive: "bg-danger-soft text-destructive",
      },
    },
    defaultVariants: { variant: "neutral" },
  },
);

function Badge({
  className,
  variant = "neutral",
  asChild = false,
  ...props
}: React.ComponentProps<"span"> & VariantProps<typeof badgeVariants> & { asChild?: boolean }) {
  const Comp = asChild ? Slot.Root : "span";
  return (
    <Comp
      data-slot="badge"
      data-variant={variant}
      className={cn(badgeVariants({ variant }), className)}
      {...props}
    />
  );
}

export { Badge, badgeVariants };
