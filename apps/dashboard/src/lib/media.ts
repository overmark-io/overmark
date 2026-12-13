import { useSyncExternalStore } from "react";

// Media queries as React state (dashboard design §6.5 layout by width, §9.1 breakpoints).

export const WIDE = "(min-width: 1024px)";
export const PHONE = "(max-width: 639.98px)";
/** Tablet sheet: non-modal from 900 px so the list stays usable, modal below (§6.5). */
export const SHEET_NON_MODAL = "(min-width: 900px)";
export const FINE_POINTER = "(hover: hover) and (pointer: fine)";

export function matches(query: string): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function"
    ? window.matchMedia(query).matches
    : false;
}

export function useMedia(query: string): boolean {
  return useSyncExternalStore(
    (onChange) => {
      if (typeof window.matchMedia !== "function") return () => {};
      const list = window.matchMedia(query);
      list.addEventListener?.("change", onChange);
      return () => list.removeEventListener?.("change", onChange);
    },
    () => matches(query),
    () => false,
  );
}

/** Apple devices show ⌘ for the Meta key (shortcut hints). */
export const isApple = () =>
  typeof navigator !== "undefined" && /Mac|iPhone|iPad|iPod/.test(navigator.platform ?? "");
