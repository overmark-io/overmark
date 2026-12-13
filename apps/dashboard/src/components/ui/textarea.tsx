import type * as React from "react";
import { fieldFocus } from "#components/ui/input";
import { cn } from "#lib/utils";

// Textarea, the text field's look; grows with its content.

function Textarea({ className, ...props }: React.ComponentProps<"textarea">) {
  return (
    <textarea
      data-slot="textarea"
      className={cn(
        "flex field-sizing-content min-h-20 w-full rounded-md border border-input bg-background px-2.5 py-1.5 text-body text-foreground outline-hidden transition-[border-color,box-shadow] duration-(--dur-1) placeholder:text-faint coarse:text-entry disabled:cursor-not-allowed disabled:bg-muted disabled:text-faint aria-invalid:border-destructive",
        fieldFocus,
        className,
      )}
      {...props}
    />
  );
}

export { Textarea };
