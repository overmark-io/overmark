import type { RefObject } from "preact";

// The pick overlay and outline (widget design §5.1, §10.4). Positions are written by pick.ts.

export function PickOverlay({
  overlay,
  outline,
  chip,
}: {
  overlay: RefObject<HTMLDivElement | null>;
  outline: RefObject<HTMLDivElement | null>;
  chip: RefObject<HTMLSpanElement | null>;
}) {
  return (
    <>
      <div ref={overlay} class="pick-overlay" aria-hidden="true" />
      <div ref={outline} class="pick-outline" aria-hidden="true">
        <span ref={chip} class="pick-chip" />
      </div>
    </>
  );
}
