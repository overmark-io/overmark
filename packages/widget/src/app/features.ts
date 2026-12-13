import type { ComponentChildren } from "preact";

// What part B (`app/part.tsx`) gives the boot and the toolbar (widget design §12): the actions
// behind the toolbar's buttons and the layers drawn after it.

export interface Features {
  /** Toolbar Comment button and the `C` key: enter pick mode (§5.1). */
  comment(): void;
  /** Toolbar This page button and the `P` key: open the panel on "This page" (§10.4). */
  openPage(): void;
  /** Toolbar Inbox button and the `I` key: open the panel on "Inbox" (§8). */
  openInbox(): void;
  /** Open and in-progress threads on this page, for the This page button; null when unknown. */
  openCount(): number | null;
  /** Unread threads in the inbox (`total`), for the badge and the launcher; null when unknown. */
  unreadCount(): number | null;
  /**
   * Layers rendered after the toolbar, in DOM (and tab) order: panel, popover or composer, pins
   * (§10.6). Called on every render of the app.
   */
  layers(): ComponentChildren;
  /** Drawn in the dock instead of the toolbar when not null (the pick-mode hint bar). */
  dock(): ComponentChildren | null;
  /** The hotkey while the widget is open: true when part B used it (it cancels pick mode). */
  hotkey(): boolean;
  /** Escape with nothing of part A open: close part B's topmost layer; true when it did. */
  escape(): boolean;
  /** Called after the session changes (signed in, signed out, ended). */
  onSession(): void;
  /** Open a thread from an `overmark-thread=` link once the page's threads are loaded (SA9). */
  thread(id: string): void;
  /** Called when the widget is hidden (pins and layers should go too). */
  onHide(): void;
}
