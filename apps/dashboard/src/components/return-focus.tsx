import { useLayoutEffect, useRef } from "react";

// Radix Dialog returns focus only to its own <Dialog.Trigger>; ours open from state (a button, a
// menu item, a shortcut). This remembers what had focus when `open` turned true, and hands it
// back on close (restyle design §10.1): a menu item's own menu trigger when the dialog was
// opened from a menu (the item is gone by then), else `fallback`'s element or the page's h1 when
// the opener is gone.

function opener(): HTMLElement | null {
  const active = document.activeElement;
  if (!(active instanceof HTMLElement) || active === document.body) return null;
  const menu = active.closest<HTMLElement>("[role=menu]");
  if (menu?.id) {
    const trigger = document.querySelector<HTMLElement>(`[aria-controls="${CSS.escape(menu.id)}"]`);
    if (trigger) return trigger;
  }
  return active;
}

export function useReturnFocus(open: boolean, fallback?: () => HTMLElement | null | undefined) {
  const saved = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (open) saved.current = opener();
  }, [open]);
  /** For `onCloseAutoFocus`. */
  return (event: Event) => {
    event.preventDefault();
    const was = saved.current;
    saved.current = null;
    // The same control redrawn meanwhile (an icon button whose tooltip chunk arrived while the
    // dialog was open) is a new element with the same id.
    const back = was?.isConnected ? was : was?.id ? document.getElementById(was.id) : null;
    if (back?.isConnected) back.focus();
    else (fallback?.() ?? document.querySelector<HTMLElement>("main h1"))?.focus();
  };
}
