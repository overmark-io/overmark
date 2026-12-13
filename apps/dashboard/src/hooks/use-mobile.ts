import { useSyncExternalStore } from "react";

// shadcn's hook with the dashboard's breakpoint (restyle design §7.1): below 1024 px the sidebar
// is the phone/tablet sheet. Read synchronously, so the first paint already has the right shell.

const MOBILE_BREAKPOINT = 1024;
const QUERY = `(max-width: ${MOBILE_BREAKPOINT - 0.02}px)`;

const subscribe = (onChange: () => void) => {
  const mql = window.matchMedia(QUERY);
  mql.addEventListener("change", onChange);
  return () => mql.removeEventListener("change", onChange);
};

export function useIsMobile(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => window.matchMedia(QUERY).matches,
    () => false,
  );
}
