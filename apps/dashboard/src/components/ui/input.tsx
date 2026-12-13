import type * as React from "react";
import { cn } from "#lib/utils";

// Text field: 32 px, radius 7, the panel colour with a 1 px `input` edge, 13 px text (16 px on
// coarse pointers, 44 px tall, so iOS never zooms). Focus moves the edge to the ring colour and
// adds a 3 px halo at 20 %; invalid is a destructive edge (the message and icon come from the
// field).

const fieldFocus =
  "focus-visible:border-ring focus-visible:shadow-[0_0_0_3px_color-mix(in_oklch,var(--ring)_20%,transparent)]";

function Input({ className, type, ...props }: React.ComponentProps<"input">) {
  return (
    <input
      type={type}
      data-slot="input"
      className={cn(
        "h-8 w-full min-w-0 rounded-md border border-input bg-background px-2.5 text-body text-foreground outline-hidden transition-[border-color,box-shadow] duration-(--dur-1) coarse:h-11 coarse:text-entry",
        "placeholder:text-faint hover:not-focus-visible:not-aria-invalid:border-muted-foreground",
        fieldFocus,
        "read-only:bg-muted disabled:cursor-not-allowed disabled:bg-muted disabled:text-faint aria-invalid:border-destructive",
        className,
      )}
      {...props}
    />
  );
}

export { fieldFocus, Input };
