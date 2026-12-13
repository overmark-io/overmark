import type { ReactNode } from "react";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "#components/ui/dialog";
import { useReturnFocus } from "./return-focus";

// A form dialog (restyle design §6.3): title, optional description, a scrolling body and the
// actions. Focus goes to `[data-autofocus]` or the first field, but not to a text field on touch
// (no keyboard pop-up, dashboard design §9.12); Radix returns it to the opener on close.

const FOCUSABLE =
  "[data-autofocus], input:not([type=hidden]):not([disabled]), textarea, select, button:not([data-slot=dialog-close])";

export function focusFirst(container: HTMLElement | null) {
  if (!container) return false;
  const target =
    container.querySelector<HTMLElement>("[data-autofocus]") ??
    container.querySelector<HTMLElement>(FOCUSABLE);
  const coarse = window.matchMedia?.("(pointer: coarse)").matches;
  if (!target) {
    // Nothing to focus but Close (the shortcuts dialog): the dialog itself takes focus. Left on
    // the opener behind the modal, focus kept that button's tooltip open above the dialog, and
    // Escape closed the tooltip instead of the dialog.
    container.focus();
    return false;
  }
  if (coarse && target.matches("input, textarea")) {
    container.focus();
    return true;
  }
  target.focus();
  return true;
}

export function FormDialog({
  open,
  onClose,
  title,
  description,
  actions,
  children,
  size: _size = "form",
  shownOnce = false,
  className,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: ReactNode;
  actions?: ReactNode;
  children?: ReactNode;
  /** Both sizes are 440 px wide; the name tells callers what the dialog is for. */
  size?: "form" | "confirm";
  /**
   * Holds something shown only once (a new API key or invite link): a stray click outside must
   * not throw it away (review S2). Done, × and Escape still close it.
   */
  shownOnce?: boolean;
  className?: string;
}) {
  const returnFocus = useReturnFocus(open);
  return (
    <Dialog open={open} onOpenChange={(next) => (next ? undefined : onClose())}>
      <DialogContent
        onCloseAutoFocus={returnFocus}
        {...(description ? {} : { "aria-describedby": undefined })}
        tabIndex={-1}
        className={className}
        onInteractOutside={shownOnce ? (event) => event.preventDefault() : undefined}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          focusFirst(event.currentTarget as HTMLElement);
        }}
      >
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          {description ? <DialogDescription>{description}</DialogDescription> : null}
        </DialogHeader>
        <DialogBody>{children}</DialogBody>
        {actions ? <DialogFooter>{actions}</DialogFooter> : null}
      </DialogContent>
    </Dialog>
  );
}
