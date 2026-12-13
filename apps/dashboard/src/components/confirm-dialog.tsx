import { type ReactNode, useId, useState } from "react";
import { Note } from "#components/note";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "#components/ui/alert-dialog";
import { Input } from "#components/ui/input";
import { Button } from "./button";
import { useReturnFocus } from "./return-focus";

// Destructive confirmations (restyle design §6.3; dashboard design §4.3) on AlertDialog: Cancel
// is focused, the danger button names verb and object. `typeToConfirm` enables it only once the
// exact name is typed; the typed text lives inside the content, which unmounts on close, so a
// reopened dialog starts empty and disabled (code review B4).

export function ConfirmDialog({
  open,
  onClose,
  title,
  children,
  confirmLabel,
  onConfirm,
  pending,
  error,
  typeToConfirm,
  fallbackFocus,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
  confirmLabel: string;
  onConfirm: () => void;
  pending?: boolean;
  error?: string | null;
  typeToConfirm?: string;
  /** Where focus goes on close when the opener is gone (the page's h1 otherwise). */
  fallbackFocus?: () => HTMLElement | null | undefined;
}) {
  const returnFocus = useReturnFocus(open, fallbackFocus);
  return (
    <AlertDialog open={open} onOpenChange={(next) => (next ? undefined : onClose())}>
      <AlertDialogContent onCloseAutoFocus={returnFocus}>
        <ConfirmBody
          title={title}
          confirmLabel={confirmLabel}
          onConfirm={onConfirm}
          pending={pending}
          error={error}
          typeToConfirm={typeToConfirm}
        >
          {children}
        </ConfirmBody>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function ConfirmBody({
  title,
  children,
  confirmLabel,
  onConfirm,
  pending,
  error,
  typeToConfirm,
}: {
  title: string;
  children: ReactNode;
  confirmLabel: string;
  onConfirm: () => void;
  pending?: boolean;
  error?: string | null;
  typeToConfirm?: string;
}) {
  const [typed, setTyped] = useState("");
  const inputId = useId();
  const ready = typeToConfirm === undefined || typed === typeToConfirm;
  return (
    <>
      <AlertDialogHeader>
        <AlertDialogTitle>{title}</AlertDialogTitle>
        <AlertDialogDescription asChild>
          <div>{children}</div>
        </AlertDialogDescription>
      </AlertDialogHeader>
      {typeToConfirm !== undefined ? (
        <div className="flex flex-col gap-1.5">
          <label htmlFor={inputId} className="text-control text-foreground">
            Type <span className="font-mono">{typeToConfirm}</span> to confirm
          </label>
          <Input
            id={inputId}
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            autoComplete="off"
            spellCheck={false}
          />
        </div>
      ) : null}
      {error ? (
        <Note tone="error" role="alert">
          {error}
        </Note>
      ) : null}
      <AlertDialogFooter>
        <AlertDialogCancel>Cancel</AlertDialogCancel>
        <Button
          variant="destructive"
          pending={pending}
          pendingLabel="Working…"
          disabled={!ready}
          onClick={onConfirm}
        >
          {confirmLabel}
        </Button>
      </AlertDialogFooter>
    </>
  );
}
