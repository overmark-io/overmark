import { cva, type VariantProps } from "class-variance-authority";
import type * as React from "react";
import { Button } from "#components/ui/button";
import { cn } from "#lib/utils";

// InputGroup: a text field with prefix/suffix slots (copy button, colour swatch, search icon). 32
// px tall (44 px coarse; 40 px around a colour swatch, its hit area), 13 px text (16 px coarse);
// focus moves the whole group's edge to the ring with the 20 % halo.

function InputGroup({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="input-group"
      className={cn(
        "group/input-group relative flex h-8 w-full min-w-0 items-center rounded-md border border-input bg-background outline-hidden transition-[border-color,box-shadow] duration-(--dur-1) has-[[type=color]]:h-10 coarse:h-11",
        "has-[[data-slot=input-group-control]:focus-visible]:border-ring has-[[data-slot=input-group-control]:focus-visible]:shadow-[0_0_0_3px_color-mix(in_oklch,var(--ring)_20%,transparent)]",
        "has-[[aria-invalid=true]]:border-destructive has-disabled:bg-muted",
        className,
      )}
      {...props}
    />
  );
}

const inputGroupAddonVariants = cva(
  "flex h-full items-center justify-center gap-2 text-muted-foreground select-none [&>svg:not([class*='size-'])]:size-4",
  {
    variants: {
      align: {
        "inline-start": "order-first pl-2.5",
        "inline-end": "order-last pr-0.5",
      },
    },
    defaultVariants: { align: "inline-start" },
  },
);

function InputGroupAddon({
  className,
  align = "inline-start",
  ...props
}: React.ComponentProps<"div"> & VariantProps<typeof inputGroupAddonVariants>) {
  return (
    <div
      data-slot="input-group-addon"
      data-align={align}
      className={cn(inputGroupAddonVariants({ align }), className)}
      {...props}
    />
  );
}

function InputGroupButton({
  className,
  variant = "ghost",
  size = "icon-sm",
  ...props
}: React.ComponentProps<typeof Button>) {
  return (
    // Square on coarse pointers only when it is an icon button: a labelled one ("Copy") keeps
    // its width, or the label spills out of the field on phones.
    <Button
      variant={variant}
      size={size}
      className={cn(
        size?.startsWith("icon") && "size-7 coarse:size-9",
        size === "sm" && "h-6.5",
        className,
      )}
      {...props}
    />
  );
}

function InputGroupInput({ className, ...props }: React.ComponentProps<"input">) {
  return (
    <input
      data-slot="input-group-control"
      className={cn(
        "h-full min-w-0 flex-1 rounded-md bg-transparent px-2.5 text-body text-foreground outline-hidden placeholder:text-faint coarse:text-entry",
        className,
      )}
      {...props}
    />
  );
}

export { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput };
