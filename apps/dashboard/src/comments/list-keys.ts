import { useEffect, useRef } from "react";
import { isTyping, LAYERS, NON_MODAL_PANE } from "../lib/typing";

// Keyboard on a comment list (dashboard design §6.1, §9.12), active only when focus is in the
// app's main region and not in a field: j / k or ↓ / ↑ move the selection, Enter opens, / focuses
// search, Esc closes, ? opens the shortcut help.

export interface ListKeyHandlers {
  move: (step: 1 | -1) => void;
  open?: () => void;
  focusSearch?: () => void;
  escape?: () => void;
  help?: () => void;
}

export function useListKeys(handlers: ListKeyHandlers): void {
  const ref = useRef(handlers);
  ref.current = handlers;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
      const active = document.activeElement;
      if (isTyping(active)) return;
      // Only inside the app's main region (or with nothing focused), never in menus or dialogs.
      const main = document.getElementById("content");
      // The tablet's non-modal thread sheet is portaled out of <main> but is part of the screen.
      const inMain =
        !active ||
        active === document.body ||
        Boolean(main?.contains(active)) ||
        Boolean(active.closest(NON_MODAL_PANE));
      if (!inMain || active?.closest(LAYERS)) return;
      const h = ref.current;
      if (e.key === "j" || e.key === "ArrowDown") {
        if (e.key === "ArrowDown" && !active?.closest("[data-row]")) return;
        e.preventDefault();
        h.move(1);
      } else if (e.key === "k" || e.key === "ArrowUp") {
        if (e.key === "ArrowUp" && !active?.closest("[data-row]")) return;
        e.preventDefault();
        h.move(-1);
      } else if (e.key === "/" && h.focusSearch) {
        e.preventDefault();
        h.focusSearch();
      } else if (e.key === "Escape" && h.escape) {
        h.escape();
      } else if (e.key === "?" && h.help) {
        e.preventDefault();
        h.help();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);
}
