import { type ReactElement, type RefObject, useLayoutEffect, useRef, useState } from "react";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "#components/ui/tooltip";

// The icon button's tooltip (restyle design §6.3), a lazy chunk. It shows on hover and on
// keyboard focus, never while the button's own menu is open, and not when focus merely comes
// back to the button after a menu or dialog closed by pointer (that focus is not
// `:focus-visible`). It takes no pointer events, so it cannot cover a neighbouring control.

export default function IconButtonTooltip({
  label,
  children,
  refocus,
}: {
  label: string;
  children: ReactElement;
  /** True when the button had focus before this chunk arrived and replaced it. */
  refocus: RefObject<boolean>;
}) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, when this replaces the plain button
  useLayoutEffect(() => {
    if (refocus.current && document.activeElement === document.body) {
      trigger.current?.focus({ preventScroll: true });
    }
    // A pointer can be stationary over the button by the time the tooltip loads. In that
    // case Radix hasn't seen a pointermove yet; keep the same 500 ms hover delay.
    const el = trigger.current;
    if (!el?.matches(":hover")) return;
    const timeout = setTimeout(() => {
      if (el.matches(":hover") && el.getAttribute("aria-expanded") !== "true") setOpen(true);
    }, 500);
    return () => clearTimeout(timeout);
  }, []);
  return (
    <TooltipProvider>
      <Tooltip
        open={open}
        onOpenChange={(next) => {
          const el = trigger.current;
          setOpen(
            next &&
              Boolean(el) &&
              el?.getAttribute("aria-expanded") !== "true" &&
              Boolean(el?.matches(":hover, :focus-visible")),
          );
        }}
      >
        <TooltipTrigger asChild ref={trigger}>
          {children}
        </TooltipTrigger>
        <TooltipContent className="pointer-events-none">{label}</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}
