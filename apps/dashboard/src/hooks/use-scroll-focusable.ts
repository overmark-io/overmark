import { type RefObject, useLayoutEffect, useState } from "react";

/**
 * `tabIndex` for a scrolling box (WCAG 2.1.1, axe `scrollable-region-focusable`): 0 while its
 * content overflows, so a keyboard can scroll it; none otherwise, so short values add no tab stop.
 */
export function useScrollFocusable(ref: RefObject<HTMLElement | null>): 0 | undefined {
  const [overflows, setOverflows] = useState(false);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () =>
      setOverflows(el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return overflows ? 0 : undefined;
}
