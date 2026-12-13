import { type ComponentChildren, createPortal, type RefObject } from "preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";

// A menu (widget design §10.6): `role="menu"`, ↑ ↓ Home End move, Enter acts, Escape and Tab
// close it and return focus to the trigger. Focus moves to the first item as soon as there is
// one (items may arrive later, after a request). A menu inside a layer floats: it is drawn in the
// root, outside the layer that would clip it, at its trigger, and opens upwards when there is no
// room below (deviation C5).

export interface MenuProps {
  id: string;
  label: string;
  /** The button that opened it; focus returns here. */
  trigger: RefObject<HTMLElement | null>;
  onClose: () => void;
  children: ComponentChildren;
  /** Placed in the root beside the trigger (menus inside layers). */
  float?: boolean;
}

const GAP = 4;
const EDGE = 8;

/** Where a floating menu goes: below the trigger, or above it when that has more room. */
export function placeMenu(
  t: { left: number; right: number; top: number; bottom: number },
  size: { w: number; h: number },
  view: { w: number; h: number },
  alignRight: boolean,
): { x: number; y: number; max: number } {
  const below = view.h - t.bottom - GAP - EDGE;
  const above = t.top - GAP - EDGE;
  const down = size.h <= below || below >= above;
  const max = Math.max(0, down ? below : above);
  const h = Math.min(size.h, max);
  const x = alignRight ? t.right - size.w : t.left;
  return {
    x: Math.round(Math.min(Math.max(EDGE, x), view.w - EDGE - size.w)),
    y: Math.round(down ? t.bottom + GAP : t.top - GAP - h),
    max: Math.floor(max),
  };
}

export function Menu({ id, label, trigger, onClose, children, float }: MenuProps) {
  const ref = useRef<HTMLDivElement>(null);
  const focused = useRef(false);

  const items = () =>
    Array.from(ref.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]') ?? []);

  // Focus moves in before paint, not on the next frame (which a background tab delays), and as
  // soon as the first item exists. Floating menus are placed first: they are measured here.
  useLayoutEffect(() => {
    const el = ref.current;
    const t = trigger.current;
    if (float && el && t) {
      const root = el.parentElement as HTMLElement;
      const r = root.getBoundingClientRect();
      const b = t.getBoundingClientRect();
      // Rectangles are in page px; the root may be counter-zoomed (`ui/frame.ts`).
      const k = root.offsetWidth / (r.width || 1);
      el.style.removeProperty("max-height");
      const at = placeMenu(
        {
          left: (b.left - r.left) * k,
          right: (b.right - r.left) * k,
          top: (b.top - r.top) * k,
          bottom: (b.bottom - r.top) * k,
        },
        { w: el.offsetWidth, h: el.offsetHeight },
        { w: root.offsetWidth, h: root.offsetHeight },
        b.left - r.left > r.width / 2,
      );
      el.style.setProperty("left", `${at.x}px`);
      el.style.setProperty("top", `${at.y}px`);
      el.style.setProperty("max-height", `${at.max}px`);
    }
    if (!focused.current) {
      const first = items()[0];
      if (first) {
        focused.current = true;
        first.focus({ preventScroll: true });
      }
    }
  });

  useEffect(() => {
    const root = ref.current?.getRootNode() as ShadowRoot | Document | undefined;
    // A click anywhere outside the menu (and its trigger) closes it.
    const onDown = (e: Event) => {
      const path = e.composedPath();
      if (
        ref.current &&
        !path.includes(ref.current) &&
        !path.includes(trigger.current as EventTarget)
      ) {
        onClose();
      }
    };
    // A floating menu does not follow its trigger: when the page or a layer scrolls, it closes.
    const onScroll = (e: Event) => {
      if (float && !e.composedPath().includes(ref.current as EventTarget)) onClose();
    };
    const doc = ref.current?.ownerDocument;
    doc?.addEventListener("pointerdown", onDown, true);
    root?.addEventListener("pointerdown", onDown, true);
    doc?.addEventListener("scroll", onScroll, true);
    root?.addEventListener("scroll", onScroll, true);
    return () => {
      doc?.removeEventListener("pointerdown", onDown, true);
      root?.removeEventListener("pointerdown", onDown, true);
      doc?.removeEventListener("scroll", onScroll, true);
      root?.removeEventListener("scroll", onScroll, true);
    };
  }, []);

  const close = (refocus: boolean) => {
    onClose();
    if (refocus) trigger.current?.focus();
  };

  const onKeyDown = (e: KeyboardEvent) => {
    const list = items();
    const root = ref.current?.getRootNode() as ShadowRoot | undefined;
    const active = (root?.activeElement ?? null) as HTMLElement | null;
    const i = active ? list.indexOf(active) : -1;
    const move = (to: number) => {
      e.preventDefault();
      list[(to + list.length) % list.length]?.focus();
    };
    switch (e.key) {
      case "ArrowDown":
        return move(i + 1);
      case "ArrowUp":
        return move(i - 1);
      case "Home":
        return move(0);
      case "End":
        return move(list.length - 1);
      case "Escape":
        e.preventDefault();
        e.stopPropagation();
        return close(true);
      case "Tab":
        // Back on the trigger first, so Tab moves on from there.
        return close(!!float);
    }
  };

  const menu = (
    <div
      ref={ref}
      id={id}
      class={`menu${float ? " floating" : ""}`}
      role="menu"
      aria-label={label}
      onKeyDown={onKeyDown}
    >
      {children}
    </div>
  );
  const root = float ? (trigger.current?.closest(".root") as HTMLElement | null) : null;
  return root ? createPortal(menu, root) : menu;
}

export function MenuItem({
  onSelect,
  children,
}: {
  onSelect: () => void;
  children: ComponentChildren;
}) {
  return (
    <button type="button" class="menu-item" role="menuitem" tabIndex={-1} onClick={onSelect}>
      {children}
    </button>
  );
}

/**
 * A button that opens a menu (the thread's status, assignee and ⋯ menus). `items` gets `pick`,
 * which closes the menu, returns focus to the button and runs the action.
 */
export function MenuButton({
  id,
  label,
  class: cls,
  busy,
  title,
  describedBy,
  face,
  onOpen,
  items,
}: {
  id: string;
  label: string;
  class: string;
  busy?: boolean;
  title?: string;
  describedBy?: string;
  face: ComponentChildren;
  onOpen?: () => void;
  items: (pick: (fn: () => void) => () => void) => ComponentChildren;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLButtonElement>(null);
  const pick = (fn: () => void) => () => {
    setOpen(false);
    ref.current?.focus();
    fn();
  };
  // Escape on the trigger of an open menu (focus can be there while items load) closes the menu,
  // not the layer around it.
  const onKeyDown = (e: KeyboardEvent) => {
    if (open && e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
    }
  };
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: Escape from the trigger of an open menu
    <span class="menu-anchor" onKeyDown={onKeyDown}>
      <button
        ref={ref}
        type="button"
        class={`btn small ${cls}`}
        aria-label={label}
        title={title}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-busy={busy || undefined}
        aria-describedby={describedBy}
        onClick={() => {
          if (busy) return;
          if (!open) onOpen?.();
          setOpen(!open);
        }}
      >
        {face}
      </button>
      {open && (
        <Menu id={id} label={label} trigger={ref} onClose={() => setOpen(false)} float>
          {items(pick)}
        </Menu>
      )}
    </span>
  );
}
