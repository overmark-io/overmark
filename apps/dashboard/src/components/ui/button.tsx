import { cva, type VariantProps } from "class-variance-authority";
import { Slot } from "radix-ui";
import type * as React from "react";
import { cn } from "#lib/utils";

// Button: drawn 28 / 32 / 36 px, the hit area extended by `::before` to 40 px on fine pointers
// and 44 px on coarse ones, so the visual size stays. Ink primary with a one-pixel inner
// highlight (no gradient image); secondary is the panel colour on a ring shadow; destructive is
// red text on its soft tint; resolve is green text on its soft green tint. Colours change in 140 ms, the press scales to 0.97 in 160 ms.
// Disabled and pending (`aria-disabled`) read as a muted fill with muted text, not opacity (faint
// text there is 4.3:1, under AA).

const buttonVariants = cva(
  [
    "group/button relative inline-flex shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-md text-control select-none",
    "transition-[color,background-color,box-shadow,scale] duration-[140ms,140ms,140ms,160ms] ease-(--ease-out) outline-hidden active:not-aria-disabled:not-disabled:scale-[0.97]",
    "focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background",
    "disabled:pointer-events-none disabled:text-muted-foreground aria-disabled:cursor-not-allowed aria-disabled:text-muted-foreground aria-disabled:[&_svg]:text-muted-foreground!",
    "before:absolute before:content-['']",
    "[&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  ],
  {
    variants: {
      variant: {
        default:
          "bg-primary text-primary-foreground shadow-[inset_0_1px_0_oklch(1_0_0/0.14)] hover:not-aria-disabled:bg-primary-hover aria-expanded:bg-primary-hover disabled:bg-muted disabled:shadow-none aria-disabled:bg-muted aria-disabled:shadow-none",
        secondary:
          "bg-background text-foreground shadow-1 hover:not-aria-disabled:bg-muted aria-expanded:bg-muted disabled:bg-muted aria-disabled:bg-muted",
        outline:
          "bg-background text-foreground shadow-1 hover:not-aria-disabled:bg-muted aria-expanded:bg-muted disabled:bg-muted aria-disabled:bg-muted",
        ghost:
          "text-foreground hover:not-aria-disabled:bg-muted aria-expanded:bg-muted [&_svg]:text-muted-foreground hover:[&_svg]:text-foreground",
        resolve:
          "bg-resolve text-resolve-foreground hover:not-aria-disabled:bg-[color-mix(in_oklch,var(--resolve)_88%,var(--resolve-foreground))] aria-expanded:bg-[color-mix(in_oklch,var(--resolve)_88%,var(--resolve-foreground))] disabled:bg-muted aria-disabled:bg-muted",
        destructive:
          "bg-danger-soft text-destructive hover:not-aria-disabled:bg-[color-mix(in_oklch,var(--danger-soft)_80%,var(--destructive))] disabled:bg-muted aria-disabled:bg-muted",
        link: "text-brand underline decoration-[color-mix(in_oklch,currentColor_40%,transparent)] underline-offset-[3px] hover:decoration-current",
      },
      size: {
        default:
          "h-8 px-3 before:-inset-y-1 coarse:before:-inset-y-1.5 has-[>svg:first-child]:pl-2.5",
        sm: "h-7 px-2.5 before:-inset-y-1.5 coarse:before:-inset-y-2",
        lg: "h-9 px-4 before:-inset-y-0.5 coarse:before:-inset-y-1",
        icon: "size-8 before:-inset-1 coarse:before:-inset-1.5",
        "icon-sm": "size-7 before:-inset-1.5 coarse:before:-inset-2",
      },
    },
    compoundVariants: [
      {
        // Inline text links: text height, hit area extended to 40 px (44 px coarse).
        variant: "link",
        className:
          "h-auto rounded-xs px-0 has-[>svg:first-child]:pl-0 before:-inset-x-1 before:-inset-y-[11px] coarse:before:-inset-y-[13px]",
      },
    ],
    defaultVariants: { variant: "default", size: "default" },
  },
);

function Button({
  className,
  variant = "default",
  size = "default",
  asChild = false,
  type,
  ...props
}: React.ComponentProps<"button"> &
  VariantProps<typeof buttonVariants> & {
    asChild?: boolean;
  }) {
  const Comp = asChild ? Slot.Root : "button";
  return (
    <Comp
      data-slot="button"
      data-variant={variant}
      data-size={size}
      type={asChild ? type : (type ?? "button")}
      className={cn(buttonVariants({ variant, size, className }))}
      {...props}
    />
  );
}

export { Button, buttonVariants };
