import { createContext } from "preact";
import { useContext } from "preact/hooks";
import type { ApiClient } from "../api/client";
import type { Features } from "../app/features";
import type { AppStore } from "../app/state";
import type { Connector } from "../session/connect";
import type { SessionController } from "../session/session";
import type { Pos } from "./position";

/** What every component may reach: the store and the domain controllers (widget design §3.1). */
export interface AppContextValue {
  store: AppStore;
  session: SessionController;
  connector: Connector;
  /** The widget API client (the guest email menu item, notifications design §4.3). */
  api: ApiClient;
  features: Features;
  base: string;
  /** Hide the widget for this tab (×, menu, Escape-hotkey); focus goes back to the page. */
  hide(): void;
  /** Open the widget as an explicit trigger does. */
  open(): void;
  /** Move the toolbar (§14): remembered for this site (key `t`) and announced. */
  move(to: Pos): void;
  /** Persist the pins switch (§4.5 key `p`). */
  setPins(visible: boolean): void;
  /** Called by the toolbar so the app can focus it (hotkey, closing a layer). */
  registerToolbar(focus: (() => void) | null): void;
  /** Whether storage is persistent (the account menu notes it when not). */
  persistent: boolean;
}

export const AppContext = createContext<AppContextValue | null>(null);

export function useApp(): AppContextValue {
  const value = useContext(AppContext);
  if (!value) throw new Error("useApp outside AppContext");
  return value;
}
