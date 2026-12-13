import { useLayoutEffect, useRef } from "preact/hooks";
import * as S from "../core/strings";
import { IconClose, IconPage } from "../ui/icons";
import { usePart } from "../ui/part";

// The hint bar (widget design §5.1): replaces the toolbar while picking.

export function HintBar() {
  const part = usePart();
  const ref = useRef<HTMLDivElement>(null);
  const coarse = part.win.matchMedia?.("(pointer: coarse)").matches;
  useLayoutEffect(() => {
    // Keyboard users start on Whole page; the page's own focus order takes over with Tab.
    ref.current?.querySelector<HTMLElement>("button")?.focus({ preventScroll: true });
  }, []);
  return (
    <div ref={ref} class="hintbar toolbar surface" role="toolbar" aria-label={S.pickHint}>
      <span class="hint-text">{coarse ? S.pickHintTouch : S.pickHint}</span>
      <span class="tb-divider" aria-hidden="true" />
      <button type="button" class="btn" onClick={() => part.compose(null)}>
        <IconPage />
        {S.wholePage}
      </button>
      <button type="button" class="btn" onClick={() => part.cancelPick()}>
        <IconClose />
        {S.cancel}
      </button>
    </div>
  );
}
