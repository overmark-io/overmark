import { useEffect } from "preact/hooks";
import type { Toast as ToastData } from "../app/state";

/**
 * A short message above the toolbar (widget design §10.4): `role="status"`, shown for
 * max(2.5 s, 60 ms per character), at most 8 s; the timer pauses while the tab is hidden.
 */
export function Toast({ toast, onDone }: { toast: ToastData; onDone: (id: number) => void }) {
  useEffect(() => {
    let left = Math.min(8000, Math.max(2500, 60 * toast.text.length));
    let started = Date.now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const run = () => {
      started = Date.now();
      timer = setTimeout(() => onDone(toast.id), left);
    };
    const onVisibility = () => {
      if (document.hidden) {
        clearTimeout(timer);
        left -= Date.now() - started;
      } else run();
    };
    if (!document.hidden) run();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [toast.id]);
  return (
    <div class="toast" role="status">
      {toast.text}
    </div>
  );
}
