import type { ApiClient } from "../api/client";
import type { ApiFailure } from "../api/errors";
import type { KeyStore } from "../core/storage";
import type { SessionController } from "../session/session";
import type { AppStore } from "./state";

/** What part B's controllers get from the boot (`app/start.ts`). */
export interface PartDeps {
  store: AppStore;
  api: ApiClient;
  session: SessionController;
  /** The instance's URL and the project's public key (the loader's context). */
  base: string;
  pk: string;
  /** Read once at boot (§3.3). */
  win: Window & typeof globalThis;
  host: HTMLElement;
  root: ShadowRoot;
  container: HTMLElement;
  /** localStorage keys of this project. */
  local: KeyStore;
  /** sessionStorage keys of this project. */
  tab: KeyStore;
  toast(text: string): void;
  /** Polite announcement through the live region. */
  announce(text: string): void;
  /** Post to the other tabs of this project (`BroadcastChannel`). */
  broadcast(message: unknown): void;
  onBroadcast(fn: (message: unknown) => void): void;
  /** Focus the toolbar (where focus goes when the layer that opened something is gone). */
  focusToolbar(): void;
  now(): number;
  /**
   * A failed request: rethrows anything that is not an API failure, tells the session (§4.7) and
   * returns the failure with the widget's message for it (§4.8).
   */
  fail(error: unknown, during: "read" | "write", context?: "reply"): ApiFailure & { text: string };
}
