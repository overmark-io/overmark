import { type ReactNode, useLayoutEffect, useRef } from "react";
import { Sheet, SheetContent, SheetTitle } from "#components/ui/sheet";
import { SHEET_NON_MODAL, useMedia } from "#lib/media";
import { takeThreadFocus } from "./SplitView";

// The thread as a 560 px Sheet over the list, 640–1023 px (dashboard design §6.5): non-modal from
// 900 px, modal below. Its own chunk, loaded by SplitView only in that layout (review N10).

/** Escape belongs to an open mention list or an inline editor before it closes the sheet. */
const escapeTaken = (el: Element | null) =>
  Boolean(el?.matches("[role=combobox][aria-expanded=true], [data-editing] textarea"));

export function ThreadSheet({ children, onClose }: { children: ReactNode; onClose: () => void }) {
  const nonModal = useMedia(SHEET_NON_MODAL);
  const opener = useRef<Element | null>(null);
  opener.current ??= document.activeElement;
  // The sheet takes focus itself on open (no ring on a control nobody chose, C13).
  useLayoutEffect(() => {
    takeThreadFocus();
  }, []);
  return (
    <Sheet open modal={!nonModal} onOpenChange={(next) => (next ? undefined : onClose())}>
      <SheetContent
        side="right"
        showCloseButton={false}
        aria-label="Thread"
        aria-describedby={undefined}
        data-thread-pane=""
        data-modal={nonModal ? undefined : ""}
        tabIndex={-1}
        className="gap-0 bg-background p-0 data-[side=right]:w-[min(560px,100vw)] data-[side=right]:max-w-none"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          (event.currentTarget as HTMLElement).focus({ preventScroll: true });
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          const back = opener.current;
          if (back instanceof HTMLElement && back.isConnected) back.focus({ preventScroll: true });
        }}
        onEscapeKeyDown={(event) => {
          if (escapeTaken(document.activeElement)) event.preventDefault();
        }}
        // Non-modal from 900 px: the list beside it stays usable (a click there opens another
        // thread in the same sheet instead of closing it).
        onInteractOutside={(event) => {
          if (nonModal) event.preventDefault();
        }}
      >
        <SheetTitle className="sr-only">Thread</SheetTitle>
        {children}
      </SheetContent>
    </Sheet>
  );
}
