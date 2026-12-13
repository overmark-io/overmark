import type { ConsoleEntry, Screenshot } from "@overmark/shared";

// The contract between the main bundle and the capture chunk (screenshots design §4.1). Types
// only: the main bundle imports nothing from the chunk at runtime.

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** What the reporter saw at pick time, read synchronously before the chunk loads (§4.2). */
export interface View {
  /** Scroll position. */
  x: number;
  y: number;
  /** Viewport size (CSS px). */
  w: number;
  h: number;
  /** The picked element's box in the viewport; null for a whole-page comment. */
  r: Box | null;
  /** The click point in the viewport; null for a keyboard pick or the whole page. */
  p: { x: number; y: number } | null;
}

export interface Shot {
  blob: Blob;
  type: "image/webp" | "image/jpeg";
  width: number;
  height: number;
  highlight: Box | null;
  point: { x: number; y: number } | null;
}

export type ShotFailure = "csp" | "too_large" | "timeout" | "failed";
export type ShootResult = { ok: true; shot: Shot } | { ok: false; reason: ShotFailure };

/** The composer's screenshot (§7.1). */
export type ShotState =
  | { s: "busy" }
  | { s: "ready" | "removed"; v: Shot }
  | { s: "failed"; why: ShotFailure };

/** A raw console call (`[level, time, args]`) or an error event, formatted only when sent (§6.1). */
export type Entry = Event | ["error" | "warn", number, unknown[]];

export interface ShootOptions {
  host: Element;
  /** Our shadow root: the capture's own sandbox frame goes there (§4.3 step 4). */
  root: ShadowRoot;
  view: View;
  /** Hide every form field's value (`capture.maskInputs`). */
  mask: boolean;
  pk: string;
}

export interface SlotActions {
  set(next: ShotState | null): void;
  /** `capture.maskInputs`: which privacy line the slot shows. */
  mask: boolean;
}

export interface CaptureModule {
  /** Uploads `l.shot` (once) and creates the comment with it, or without it when the upload fails. */
  post: typeof import("./send").post;
  shoot(win: Window, options: ShootOptions): Promise<ShootResult>;
  formatLogs(entries: readonly Entry[], base: string, host: Element): ConsoleEntry[];
  /** Draws the composer's slot for `state` (§7.1). */
  slot(el: HTMLElement, state: ShotState | null, actions: SlotActions): void;
  /**
   * Draws a thread's thumbnail; `load` rejects with the HTTP status (0: network) (§7.2). With
   * `remove`, the lightbox offers Remove: it resolves to null once removed (and announces
   * `said`), else to the message to show.
   */
  thumb(
    el: HTMLElement,
    screenshot: Screenshot,
    load: () => Promise<Blob>,
    remove?: (said: string) => Promise<string | null>,
  ): void;
}
