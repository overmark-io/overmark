import { XIcon } from "lucide-react";
import { type ReactNode, useRef } from "react";
import { useReturnFocus } from "#components/return-focus";
import { Button } from "#components/ui/button";
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetTitle,
} from "#components/ui/sheet";
import { cn } from "#lib/utils";

// The sidebar below 1024 px (restyle design §7.2): a modal sheet from the left, loaded on the
// first open. Its dialog name is "Navigation"; its close button, "Close navigation", takes focus
// on open; Radix returns focus to the opener on close.

export default function SidebarSheet({
  open,
  onOpenChange,
  width,
  className,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  width: string;
  className?: string;
  children: ReactNode;
}) {
  const close = useRef<HTMLButtonElement>(null);
  const returnFocus = useReturnFocus(open);
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="left"
        showCloseButton={false}
        data-sidebar="sidebar"
        data-slot="sidebar"
        data-mobile="true"
        onCloseAutoFocus={returnFocus}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          close.current?.focus();
        }}
        className={cn(
          "w-(--sidebar-width) max-w-[calc(100vw-3rem)] gap-0 bg-sidebar p-0 pt-[env(safe-area-inset-top)] pl-[env(safe-area-inset-left)] text-sidebar-foreground",
          className,
        )}
        style={{ "--sidebar-width": width } as React.CSSProperties}
      >
        <SheetTitle className="sr-only">Navigation</SheetTitle>
        <SheetDescription className="sr-only">Organizations, inbox and projects</SheetDescription>
        <div className="flex justify-end px-2 pt-2">
          <SheetClose asChild>
            <Button ref={close} variant="ghost" size="icon" aria-label="Close navigation">
              <XIcon strokeWidth={1.5} />
            </Button>
          </SheetClose>
        </div>
        <div className="flex min-h-0 w-full flex-1 flex-col">{children}</div>
      </SheetContent>
    </Sheet>
  );
}
