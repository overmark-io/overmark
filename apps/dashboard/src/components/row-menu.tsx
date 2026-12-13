import { MoreHorizontal } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "#lib/utils";
import { DeferredMenu, type MenuItems } from "./deferred-menu";
import { IconButton } from "./icon-button";

// The "⋯" menu of a table or list row (restyle design §6.3; dashboard design §9.7): ghost,
// faint at rest on fine pointers, always in the tab order and always visible on touch. The
// menu is named like its trigger ("Actions for Ada").

export function RowMenu({
  label,
  children,
  className,
}: {
  label: string;
  children: ReactNode | MenuItems;
  className?: string;
}) {
  return (
    <DeferredMenu
      label={label}
      align="end"
      trigger={
        <IconButton
          label={label}
          icon={MoreHorizontal}
          deferTooltip
          className={cn(
            "fine:text-faint fine:hover:text-foreground fine:focus-visible:text-foreground fine:aria-expanded:text-foreground [&_svg]:text-current!",
            className,
          )}
        />
      }
    >
      {typeof children === "function" ? children : () => children}
    </DeferredMenu>
  );
}
