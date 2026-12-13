import type { ComponentProps } from "react";
import { Button as UiButton } from "#components/ui/button";

// The shadcn Button plus `pending` (restyle design §6.3): a pending button shows `pendingLabel`,
// stays focusable but `aria-disabled`, and ignores presses, so a second click never sends twice
// and screen readers still find it. `disabled` behaves the same way, for the same reasons.

export type ButtonProps = ComponentProps<typeof UiButton> & {
  pending?: boolean;
  pendingLabel?: string;
};

export function Button({
  pending,
  pendingLabel = "Saving…",
  disabled,
  onClick,
  children,
  asChild,
  ...props
}: ButtonProps) {
  const inactive = Boolean(pending || disabled);
  return (
    <UiButton
      asChild={asChild}
      aria-disabled={inactive || undefined}
      aria-busy={pending || undefined}
      onClick={(event) => {
        if (inactive) {
          event.preventDefault();
          return;
        }
        onClick?.(event);
      }}
      {...props}
    >
      {pending && !asChild ? pendingLabel : children}
    </UiButton>
  );
}
