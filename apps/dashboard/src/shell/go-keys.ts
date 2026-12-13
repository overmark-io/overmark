import { useNavigate } from "@tanstack/react-router";
import { useEffect } from "react";
import { isTyping, LAYERS } from "../lib/typing";

// Global shortcuts (dashboard design §9.12): `g i` Inbox, `g p` the current organization's
// projects. Never while typing in a field, and only with focus in the app (not in a dialog or a
// menu); the second key must follow within 1.5 s.

export function useGoKeys(projectsPath: string | null): void {
  const navigate = useNavigate();
  useEffect(() => {
    let armed = 0;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
      const active = document.activeElement;
      if (isTyping(active) || active?.closest(LAYERS)) return;
      if (armed && Date.now() - armed < 1500) {
        armed = 0;
        if (e.key === "i") {
          e.preventDefault();
          void navigate({ to: "/inbox" });
        } else if (e.key === "p" && projectsPath) {
          e.preventDefault();
          void navigate({ to: projectsPath });
        }
        return;
      }
      armed = e.key === "g" ? Date.now() : 0;
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [navigate, projectsPath]);
}
