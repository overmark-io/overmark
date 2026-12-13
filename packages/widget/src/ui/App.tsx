import { useStore } from "../core/store";
import * as S from "../core/strings";
import { AppContext, type AppContextValue, useApp } from "./context";
import { IconComment, Spinner } from "./icons";
import { Launcher } from "./Launcher";
import { SessionCard } from "./SessionCard";
import { Toast } from "./Toast";
import { Toolbar } from "./Toolbar";

// The widget's tree (widget design §10.6): DOM order is tab order — live region, toolbar (or
// session card), then part B's layers (panel, popover or composer, pins), then the toast, which
// stacks above all of them.

function Dock() {
  const { store, features } = useApp();
  const ui = useStore(store, (s) => s.ui);
  const status = useStore(store, (s) => s.session.status);
  const deadInvite = useStore(store, (s) => s.session.deadInvite);
  // Read through the store, so the dock re-renders when part B's counts change.
  const unread = useStore(store, () => features.unreadCount());
  const replaced = useStore(store, () => features.dock() !== null);

  const toolbar = status === "signedIn" || status === "publicAnon";
  const card = ui.shown && !toolbar && (status !== "loading" || deadInvite);
  return (
    <div class={`dock${card ? " has-card" : ""}`}>
      {ui.shown && toolbar && (replaced ? features.dock() : <Toolbar />)}
      {ui.shown && status === "loading" && !deadInvite && (
        <div class="toolbar surface" aria-busy="true">
          <span class="toolbar-skeleton">
            <IconComment />
            {S.loading}
            <Spinner />
          </span>
        </div>
      )}
      {card && <SessionCard />}
      {!ui.shown && ui.launcher && <Launcher unread={unread} />}
    </div>
  );
}

export function App({ value }: { value: AppContextValue }) {
  const { store } = value;
  const announce = useStore(store, (s) => s.ui.announce);
  const shown = useStore(store, (s) => s.ui.shown);
  const toast = useStore(store, (s) => s.ui.toast);
  return (
    <AppContext.Provider value={value}>
      <section aria-label={S.region} class="region">
        <div class="sr-only" aria-live="polite">
          {announce}
        </div>
        <Dock />
        {shown && value.features.layers()}
        {toast && (
          <Toast
            key={toast.id}
            toast={toast}
            onDone={(id) => {
              if (store.get().ui.toast?.id === id) {
                store.set((s) => ({ ui: { ...s.ui, toast: null } }));
              }
            }}
          />
        )}
      </section>
    </AppContext.Provider>
  );
}
