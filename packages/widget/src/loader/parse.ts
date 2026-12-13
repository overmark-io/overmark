// Pure helpers of the loader (widget design §1.3, §2): hotkeys, hints and the invite token in
// the URL. Kept small: everything here counts against the loader's 2 kB budget.

/** Own copy of the shared `HOTKEY_PATTERN`; a unit test keeps them equal. */
export const HOTKEY_PATTERN = /^(?:(?:Ctrl|Alt|Shift|Meta)\+){1,3}[A-Z0-9]$/;
export const KEY_PATTERN = /^pk_[A-Za-z0-9_-]{16,64}$/;
export const MODE_PATTERN = /^[a-z0-9_-]{1,40}$/;
export const INVITE_PATTERN = /[#?&]overmark-invite=(omi_[A-Za-z0-9_-]{20,})/;
/** A thread to open (dashboard design SA9), in the same three URL forms as the invite. */
export const THREAD_PATTERN = /[#?&]overmark-thread=([A-Za-z0-9_-]{1,64})/;
export const DEFAULT_HOTKEY = "Alt+Shift+O";
/** Cached trigger settings win over the tag's hints for this long (§2.3). */
export const CACHE_MAX_AGE = 7 * 864e5;

export interface Hotkey {
  c: boolean;
  a: boolean;
  s: boolean;
  m: boolean;
  /** One upper-case letter or digit. */
  k: string;
}

export function parseHotkey(combo: string | null | undefined): Hotkey | null {
  if (!combo || !HOTKEY_PATTERN.test(combo)) return null;
  const has = (m: string) => combo.includes(`${m}+`);
  return { c: has("Ctrl"), a: has("Alt"), s: has("Shift"), m: has("Meta"), k: combo.slice(-1) };
}

type KeyLike = Pick<
  KeyboardEvent,
  "ctrlKey" | "altKey" | "shiftKey" | "metaKey" | "code" | "key" | "repeat"
>;

/**
 * Modifiers must match exactly; the key matches by `code` (`KeyO`, `Digit1`) or by the produced
 * character (macOS turns Alt+Shift+O into `Ø`; other layouts move letters).
 */
export function matchHotkey(h: Hotkey, e: KeyLike): boolean {
  return (
    !e.repeat &&
    e.ctrlKey === h.c &&
    e.altKey === h.a &&
    e.shiftKey === h.s &&
    e.metaKey === h.m &&
    (e.code === (h.k > "9" ? "Key" : "Digit") + h.k || `${e.key}`.toUpperCase() === h.k)
  );
}

export interface Hints {
  hotkey: string | null;
  button: boolean;
  /** Listen for `[data-overmark-open]`, `#overmark` links and the `#overmark` hash. */
  element: boolean;
  /** A stored session loads the bundle when idle. */
  session: boolean;
}

/**
 * Tag attributes, overridden by the cached settings `{ t, h, b, e, s }` when younger than 7
 * days. Anything unreadable in the cache is ignored.
 */
export function resolveHints(
  tag: { hotkey?: string; button?: string },
  cached: string | null | undefined,
  now: number,
): Hints {
  const h = tag.hotkey;
  const out: Hints = {
    hotkey: h === "off" ? null : h && HOTKEY_PATTERN.test(h) ? h : DEFAULT_HOTKEY,
    button: tag.button !== undefined,
    element: true,
    session: true,
  };
  try {
    const c = JSON.parse(cached as string);
    if (now - c.t < CACHE_MAX_AGE && c.t <= now) {
      out.hotkey = HOTKEY_PATTERN.test(c.h) ? c.h : null;
      out.button = c.b === 1;
      out.element = c.e === 1;
      out.session = c.s === 1;
    }
  } catch {}
  return out;
}

/**
 * The value of the parameter `pattern` matches in `href` (fragment, hash route or query) and the
 * URL without that one parameter (and without a `#` or `?` it leaves empty). Used for the invite
 * token and the thread link (SA9).
 */
export function takeParam(
  href: string,
  pattern: RegExp = INVITE_PATTERN,
): { token: string; cleaned: string } | null {
  const m = pattern.exec(href);
  if (!m) return null;
  const i = m.index;
  let end = href.slice(i + 1).search(/[&#]/);
  end = end < 0 ? href.length : i + 1 + end;
  const cut =
    href[i] !== "&" && href[end] === "&"
      ? href.slice(0, i + 1) + href.slice(end + 1)
      : href.slice(0, i) + href.slice(end);
  return { token: m[1] as string, cleaned: cut };
}

/** The invite token in `href` and the URL without it. */
export const takeInvite = (href: string) => takeParam(href, INVITE_PATTERN);

/** The thread id of an `overmark-thread=` link in `href` and the URL without it (SA9). */
export const takeThread = (href: string) => takeParam(href, THREAD_PATTERN);
