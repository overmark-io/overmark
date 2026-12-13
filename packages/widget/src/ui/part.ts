import type { Screenshot } from "@overmark/shared";
import type { MentionModel } from "@overmark/shared/mention-ranges";
import { createContext } from "preact";
import { useContext } from "preact/hooks";
import type { Pick } from "../anchor/capture";
import type { ShotState } from "../capture/types";
import type { Inbox } from "../inbox/inbox";
import type { People } from "../mentions/people";
import type { Tracker } from "../pins/tracker";
import type { PageThreads } from "../threads/page";
import type { ThreadActions } from "../threads/thread";

/** What part B's components reach (widget design §3.1): controllers and the layer actions. */
export interface PartValue {
  tracker: Tracker;
  page: PageThreads;
  thread: ThreadActions;
  inbox: Inbox;
  people: People;
  win: Window;
  host: HTMLElement;
  /** Enter pick mode (§5.1). */
  startPick(): void;
  cancelPick(): void;
  /** Open the composer for a picked element, or the whole page. */
  compose(pick: Pick | null): void;
  /** The composer's screenshot (remove, add back). */
  setShot(shot: ShotState | null): void;
  /** The capture chunk draws the composer's screenshot slot, or a thread's thumbnail (§7). */
  drawShot(el: HTMLElement, shot: ShotState): void;
  /** `commentId` when the reader may remove the screenshot (`canManage`): Remove in the lightbox. */
  drawThumb(el: HTMLElement, screenshot: Screenshot, commentId: string | null): void;
  /** Close the composer; its text stays as a draft for this page. */
  closeComposer(): void;
  /** Send the composer's comment (and register a public guest first, §4.4). */
  submit(model: MentionModel, name: string | null): Promise<string | null>;
  /** A "Not sent" new comment (§7.3): send again, or drop it (and its draft). */
  retryLocal(id: string): void;
  discardLocal(id: string): void;
  /** Open the panel on the row of a pending or "Not sent" new comment. */
  openLocal(id: string): void;
  draft(key: string): MentionModel | null;
  setDraft(key: string, model: MentionModel | null): void;
  openPanel(tab: "page" | "inbox"): void;
  closePanel(): void;
  /** Open a thread from a pin, a list row or an inbox row (§7.1, §8.3). */
  openThread(id: string, opts?: { fromPin?: boolean }): void;
  closeThread(): void;
  /** Elements to keep positioned in the tracker's pass (popover, composer, cluster list). */
  follow(
    key: string,
    el: HTMLElement | null,
    source: () => { x: number; y: number; visible: boolean } | null,
  ): void;
  reducedMotion(): boolean;
}

export const PartContext = createContext<PartValue | null>(null);

export function usePart(): PartValue {
  const v = useContext(PartContext);
  if (!v) throw new Error("usePart outside PartContext");
  return v;
}

/** A layer's keydown handler: Escape (not already handled inside) closes it (§10.6). */
export const onEscape = (close: () => void) => (e: KeyboardEvent) => {
  if (e.key !== "Escape" || e.defaultPrevented) return;
  e.preventDefault();
  e.stopPropagation();
  close();
};

/** ← → Home End over `n` items from `i` (wrapping); undefined for other keys (§10.6). */
export const roveIndex = (key: string, i: number, n: number): number | undefined =>
  ({ ArrowRight: (i + 1) % n, ArrowLeft: (i + n - 1) % n, Home: 0, End: n - 1 })[key];
