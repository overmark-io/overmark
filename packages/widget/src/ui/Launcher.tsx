import * as S from "../core/strings";
import { useApp } from "./context";
import { BrandMark } from "./icons";

/** The floating button (widget design §10.3), drawn when the project's setting is on. */
export function Launcher({ unread }: { unread: number | null }) {
  const app = useApp();
  return (
    <button
      type="button"
      class="launcher"
      aria-label={S.launcher(unread ?? 0)}
      onClick={() => app.open()}
    >
      <BrandMark size={32} />
      {unread !== null && unread > 0 && <span class="dot" aria-hidden="true" />}
    </button>
  );
}
