// The only contract between the loader and the bundle (widget design §1.3). Types only: the
// loader and the bundle share no runtime code.

export type IntentReason = "hotkey" | "invite" | "session" | "element" | "hash" | "button" | "api";

export interface Intent {
  reason: IntentReason;
  /** An explicit trigger: open the widget (and focus it). */
  open: boolean;
  /** `data-overmark-mode` or `Overmark.open({ mode })`, already checked against MODE_PATTERN. */
  mode?: string;
  /** An invite token from the URL, handed over even when storage is blocked (§2.2). */
  token?: string;
  /** A thread to open from an `overmark-thread=` link (dashboard design SA9). */
  thread?: string;
}

export interface LoaderHandle {
  trigger(intent: Intent): void;
  close(): void;
}

export interface LoaderContext {
  v: 1;
  pk: string;
  base: string;
  hints: { hotkey: string | null; button: boolean; theme: "auto" | "light" | "dark" };
  /** What fired, and what has fired since: the bundle drains this on boot. */
  intents: Intent[];
  /**
   * Page errors before the bundle loaded (`error` in the capture phase, `unhandledrejection`), at
   * most 20; the bundle takes them over at boot (screenshots design §6.2).
   */
  e?: Event[];
  /** The bundle calls this once; afterwards the loader forwards every trigger to it. */
  ready(handle: LoaderHandle): void;
}
