import type { ReactNode } from "react";
import { cn } from "#lib/utils";

// The muted line sits 6 px below the signed-out screen’s title and preserves AccountLayout’s 24
// px gap before the form.

export function Lead({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <p className={cn("-mt-[18px] mb-6 text-body text-muted-foreground", className)}>{children}</p>
  );
}

/** A 36 px icon tile on the canvas (check-email, expired links): the soft Empty State tile. */
export function IconTile({ children }: { children: ReactNode }) {
  return (
    <span
      aria-hidden="true"
      className="flex size-9 flex-none items-center justify-center rounded-md bg-background text-muted-foreground shadow-1 [&>svg]:size-[18px]"
    >
      {children}
    </span>
  );
}
