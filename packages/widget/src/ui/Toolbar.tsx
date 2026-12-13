import { useLayoutEffect, useRef, useState } from "preact/hooks";
import { useStore } from "../core/store";
import * as S from "../core/strings";
import { useApp } from "./context";
import {
  IconCheck,
  IconClose,
  IconComment,
  IconExternal,
  IconEye,
  IconEyeOff,
  IconHide,
  IconInbox,
  IconMore,
  IconMove,
  IconPage,
  IconSignOut,
} from "./icons";
import { Menu, MenuItem } from "./Menu";
import { roveIndex } from "./part";
import { ALL, nearest, type Pos, posLabel, step, vertical } from "./position";

// The toolbar (widget design §10.4, §10.6): `role="toolbar"`, one tab stop, ← → Home End move
// between its buttons (roving tabindex). Around it the grip and the body, which move the toolbar
// (§14): dragged by the body or the grip (never by a button), arrow keys on the grip.

export function Toolbar() {
  const app = useApp();
  const { store, features, session, api } = app;
  const actor = useStore(store, (s) => s.session.actor);
  const status = useStore(store, (s) => s.session.status);
  const kind = useStore(store, (s) => s.session.kind);
  const can = useStore(store, (s) => s.session.can);
  const captcha = useStore(store, (s) => s.session.config?.settings.captcha.required ?? false);
  const pinsVisible = useStore(store, (s) => s.ui.pinsVisible);
  const ref = useRef<HTMLDivElement>(null);
  const moreRef = useRef<HTMLButtonElement>(null);
  const [menu, setMenu] = useState(false);
  const [confirmForget, setConfirmForget] = useState(false);
  const [active, setActive] = useState(0);
  const [picking, setPicking] = useState(false);
  const pos = useStore(store, (s) => s.ui.pos);
  const narrow = useStore(store, (s) => s.ui.narrow);

  const buttons = () => Array.from(ref.current?.querySelectorAll<HTMLElement>("[data-tb]") ?? []);

  useLayoutEffect(() => {
    app.registerToolbar(() => {
      const list = buttons();
      (list[active] ?? list[0])?.focus();
    });
    return () => app.registerToolbar(null);
  });

  const publicAnon = status === "publicAnon";
  const commentEnabled = publicAnon ? !captcha : can?.comment !== false;
  // Read through the store, so the toolbar re-renders when part B's counts change.
  const openCount = useStore(store, () => features.openCount());
  const unread = useStore(store, () => features.unreadCount());
  const panel = useStore(store, (s) => (s.ui.panelOpen ? s.ui.panelTab : null));
  // On narrow screens the panel, a thread and the composer are sheets over the toolbar: it
  // leaves the tab order and the accessibility tree while one is open (code review S3). Only
  // the toolbar, so the rest of the region (a toast) is still announced. A toolbar at the top
  // stays above the sheets (85 % high) and in use.
  const covered = useStore(
    store,
    (s) =>
      s.ui.narrow &&
      s.ui.pos.side === "bottom" &&
      ((s.ui.panelOpen && s.session.status === "signedIn") ||
        (s.thread.id !== null && s.session.status === "signedIn") ||
        s.composer !== null),
  );

  const onKeyDown = (e: KeyboardEvent) => {
    if (menu) return;
    // C, I, P with focus in the toolbar (§10.6).
    if (!e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
      const action = {
        c: commentEnabled ? features.comment : undefined,
        i: features.openInbox,
        p: features.openPage,
      }[e.key.toLowerCase()];
      if (action) {
        e.preventDefault();
        action();
        return;
      }
    }
    const list = buttons();
    const i = list.indexOf(e.target as HTMLElement);
    if (i < 0) return;
    const to = roveIndex(e.key, i, list.length);
    if (to === undefined) return;
    e.preventDefault();
    setActive(to);
    list[to]?.focus();
  };

  // Drag (§14), by the body or the grip, never by a button: pointer capture; a press that moves
  // less than 4 px is no drag. The dock follows the pointer by `translate`; on release it moves
  // to the position nearest the pointer and eases there from where it was let go
  // (`.snap`, `translate` only; instant under reduced motion).
  const onPointerDown = (e: PointerEvent) => {
    if (e.button || (e.target as Element).closest("button:not(.grip),.menu")) return;
    e.preventDefault();
    const bar = e.currentTarget as HTMLElement;
    const dock = bar.parentElement as HTMLElement;
    const st = dock.style;
    const root = bar.closest(".root") as HTMLElement;
    const r = root.getBoundingClientRect();
    const k = root.offsetWidth / r.width;
    /** The toolbar's centre, in the root's px. */
    const mid = (b = bar.getBoundingClientRect()) => [
      ((b.left + b.right) / 2 - r.left) * k,
      ((b.top + b.bottom) / 2 - r.top) * k,
    ];
    let moved = false;
    bar.setPointerCapture(e.pointerId);
    bar.onpointermove = (m) => {
      const x = (m.clientX - e.clientX) * k;
      const y = (m.clientY - e.clientY) * k;
      if (moved || x * x + y * y > 16) {
        moved = true;
        root.classList.add("dragging");
        st.translate = `${x}px ${y}px`;
      }
    };
    bar.onpointerup = bar.onpointercancel = (u) => {
      bar.onpointermove = bar.onpointerup = bar.onpointercancel = null;
      root.classList.remove("dragging");
      const [x = 0, y = 0] = mid();
      st.translate = "";
      if (moved && u.type === "pointerup") {
        // The position nearest where the pointer was let go: what the person aimed at.
        app.move(
          nearest(
            (u.clientX - r.left) * k,
            (u.clientY - r.top) * k,
            root.offsetWidth,
            root.offsetHeight,
            narrow,
          ),
        );
        const [x2 = 0, y2 = 0] = mid();
        st.translate = `${x - x2}px ${y - y2}px`;
        void dock.offsetWidth;
        dock.classList.add("snap");
        st.translate = "";
        setTimeout(() => dock.classList.remove("snap"), 300);
      }
    };
  };

  // Roving tabindex: only the active button is in the tab order.
  const tb = (index: number) => ({
    "data-tb": "",
    tabIndex: index === active ? 0 : -1,
    onFocus: () => setActive(index),
  });

  const roleText = actor
    ? actor.type === "guest"
      ? S.guestRole
      : (S.roleNames[actor.role] ?? actor.role)
    : "";

  let i = 0;
  return (
    <div class="toolbar main surface" inert={covered} onPointerDown={onPointerDown}>
      <button
        type="button"
        class="grip"
        aria-label={S.grip(posLabel(pos))}
        title={S.moveToolbar}
        onKeyDown={(e) => {
          // Arrow keys move the toolbar (§14), and never also the toolbar's roving focus.
          const to = step(pos, e.key, narrow);
          if (to || e.key.startsWith("Arrow")) e.preventDefault();
          if (to) app.move(to);
        }}
      />
      <div
        ref={ref}
        class="tb"
        role="toolbar"
        inert={covered}
        aria-label={S.toolbar}
        onKeyDown={onKeyDown}
      >
        {publicAnon && captcha ? (
          <p class="paused">{S.paused}</p>
        ) : (
          <button
            type="button"
            class="btn primary"
            aria-label={S.commentLabel}
            title={S.commentLabel}
            aria-disabled={commentEnabled ? undefined : "true"}
            onClick={() => commentEnabled && features.comment()}
            {...tb(i++)}
          >
            <IconComment />
            <span class="label">{S.comment}</span>
          </button>
        )}
        {!publicAnon && (
          <>
            <span class="tb-divider" aria-hidden="true" />
            <button
              type="button"
              class={`btn${openCount === null ? " icon-only" : ""}`}
              aria-label={openCount === null ? S.thisPage : S.thisPageLabel(openCount)}
              aria-expanded={panel === "page"}
              onClick={features.openPage}
              {...tb(i++)}
            >
              <IconPage />
              {openCount !== null && <span class="tb-count">{openCount}</span>}
            </button>
            <span class="tb-item">
              <button
                type="button"
                class="btn icon-only"
                aria-label={unread === null ? S.inbox : S.inboxLabel(unread)}
                aria-expanded={panel === "inbox"}
                onClick={features.openInbox}
                {...tb(i++)}
              >
                <IconInbox />
              </button>
              {unread !== null && unread > 0 && (
                <span class="badge" aria-hidden="true">
                  {unread >= 100 ? "99+" : unread}
                </span>
              )}
            </span>
            <button
              type="button"
              class="btn icon-only"
              aria-label={pinsVisible ? S.hidePins : S.showPins}
              aria-pressed={pinsVisible ? "false" : "true"}
              onClick={() => app.setPins(!pinsVisible)}
              {...tb(i++)}
            >
              {pinsVisible ? <IconEye /> : <IconEyeOff />}
            </button>
          </>
        )}
        <span class="tb-item">
          <button
            ref={moreRef}
            type="button"
            class="btn icon-only"
            aria-label={S.more}
            aria-haspopup="menu"
            aria-expanded={menu}
            aria-controls={menu ? "om-account-menu" : undefined}
            onClick={() => {
              setConfirmForget(false);
              setPicking(false);
              setMenu(!menu);
            }}
            {...tb(i++)}
          >
            <IconMore />
          </button>
          {menu && (
            <Menu
              id="om-account-menu"
              label={S.more}
              trigger={moreRef}
              onClose={() => setMenu(false)}
            >
              {picking ? (
                <Picker pos={pos} narrow={narrow} move={app.move} />
              ) : (
                <>
                  {actor && (
                    <div class="menu-head">
                      <span class="menu-name truncate user-text" dir="auto">
                        {actor.name}
                      </span>
                      <span class="menu-role">
                        {actor.type === "guest" ? (
                          <span class="chip">{S.guestRole}</span>
                        ) : (
                          roleText
                        )}
                      </span>
                    </div>
                  )}
                  {!app.persistent && <p class="menu-note">{S.memoryOnly}</p>}
                  {actor && kind === "user" && (
                    <MenuItem
                      onSelect={() => {
                        setMenu(false);
                        void session.signOut();
                      }}
                    >
                      <IconSignOut />
                      {S.signOut}
                    </MenuItem>
                  )}
                  {actor && kind === "guest" && !confirmForget && (
                    <MenuItem
                      onSelect={() => {
                        // Notifications design §4.3: the popup opens inside the click (or it is
                        // blocked), then goes to the server page through a one-time code.
                        setMenu(false);
                        const w = open(
                          "about:blank",
                          "overmark-email",
                          "popup,width=480,height=640",
                        );
                        w &&
                          api.request<{ url: string }>("POST", "/guest/email-link").then(
                            (r) => {
                              w.location.href = r.url;
                            },
                            () => w.close(),
                          );
                      }}
                    >
                      <IconExternal />
                      {S.emailMe}
                    </MenuItem>
                  )}
                  {actor && kind === "guest" && !confirmForget && (
                    <MenuItem onSelect={() => setConfirmForget(true)}>
                      <IconSignOut />
                      {S.forgetMe}
                    </MenuItem>
                  )}
                  {confirmForget && (
                    <div class="menu-confirm">
                      <p>{S.forgetConfirm}</p>
                      <div class="menu-confirm-actions">
                        <button
                          type="button"
                          class="btn"
                          role="menuitem"
                          tabIndex={-1}
                          onClick={() => setConfirmForget(false)}
                        >
                          {S.cancel}
                        </button>
                        <button
                          type="button"
                          class="btn primary"
                          role="menuitem"
                          tabIndex={-1}
                          ref={(el) => el?.focus()}
                          onClick={() => {
                            setMenu(false);
                            void session.signOut();
                          }}
                        >
                          {S.forgetAction}
                        </button>
                      </div>
                    </div>
                  )}
                  <MenuItem onSelect={() => setPicking(true)}>
                    <IconMove />
                    {S.moveToolbar}
                  </MenuItem>
                  <MenuItem
                    onSelect={() => {
                      setMenu(false);
                      app.hide();
                    }}
                  >
                    <IconHide />
                    {S.hide}
                  </MenuItem>
                </>
              )}
            </Menu>
          )}
        </span>
        <button
          type="button"
          class="btn icon-only"
          aria-label={S.hide}
          onClick={() => app.hide()}
          {...tb(i++)}
        >
          <IconClose />
        </button>
      </div>
    </div>
  );
}

/**
 * The position picker in the ⋯ menu (§14): the positions as `menuitemradio` rows named like
 * "Bottom, right", in the menu's own ↑ ↓ order (narrow screens: top and bottom only). Choosing
 * one moves the toolbar (announced) and keeps the menu open.
 */
function Picker({ pos, narrow, move }: { pos: Pos; narrow: boolean; move: (p: Pos) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  // The item that opened the picker is gone: focus moves to the current position.
  useLayoutEffect(() => {
    ref.current?.querySelector<HTMLElement>('[aria-checked="true"]')?.focus();
  }, []);
  return (
    // biome-ignore lint/a11y/useSemanticElements: a group of menu items inside role="menu"
    <div ref={ref} role="group" aria-label={S.moveToolbar}>
      <p class="menu-note">{S.moveToolbar}</p>
      {ALL.filter((p) => !narrow || !vertical(p.side)).map((p) => (
        <button
          key={posLabel(p)}
          type="button"
          class="menu-item"
          role="menuitemradio"
          tabIndex={-1}
          aria-checked={p.side === pos.side && p.at === pos.at}
          onClick={() => move(p)}
        >
          <IconCheck />
          {posLabel(p)}
        </button>
      ))}
    </div>
  );
}
