// The hotkey recorder (dashboard design §5.4): the next key combination becomes `Alt+Shift+O`
// style text, checked against the server's pattern. Letters and digits come from `event.code`,
// since Alt (Option) changes `event.key` on macOS.

export const HOTKEY_TEXT = /^(?:(?:Ctrl|Alt|Shift|Meta)\+){1,3}[A-Z0-9]$/;

export type Recorded =
  | { ok: true; combo: string }
  | { ok: false; reason: "modifier" | "key" | "pending" };

export function comboFromEvent(event: {
  code: string;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  metaKey: boolean;
}): Recorded {
  const mods = [
    event.ctrlKey && "Ctrl",
    event.altKey && "Alt",
    event.shiftKey && "Shift",
    event.metaKey && "Meta",
  ].filter(Boolean) as string[];
  const m = /^(?:Key([A-Z])|Digit([0-9]))$/.exec(event.code);
  // A modifier on its own: keep listening.
  if (!m) {
    return /^(?:Control|Alt|Shift|Meta|OS)(?:Left|Right)?$/.test(event.code)
      ? { ok: false, reason: "pending" }
      : { ok: false, reason: "key" };
  }
  if (mods.length === 0) return { ok: false, reason: "modifier" };
  if (mods.length > 3) return { ok: false, reason: "key" };
  const combo = `${mods.join("+")}+${m[1] ?? m[2]}`;
  return HOTKEY_TEXT.test(combo) ? { ok: true, combo } : { ok: false, reason: "key" };
}

/** How a combination reads on this platform: ⌘ for Meta on Apple devices. */
export function displayCombo(combo: string, apple: boolean): string {
  return apple ? combo.replace("Meta", "⌘") : combo;
}
