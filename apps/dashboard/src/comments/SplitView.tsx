import { lazy, type ReactNode, Suspense, useEffect, useLayoutEffect, useRef } from "react";
import { PHONE, useMedia, WIDE } from "#lib/media";

// List and thread by width: from 1024 px side by side, each scrolling on its own (list 320 px,
// 360 px from 1440, where the four status counts fit); from 1280 px the thread's page, screenshot
// and console move into a context panel on its right (`useContextSide`). 640–1023 px the thread
// is a 560 px Sheet over the list (non-modal from 900 px, modal below); under 640 px the thread
// replaces the list as its own screen. Every thread container carries `data-thread-pane`, takes
// focus itself when a row is opened from the keyboard and never shows a ring for
// that.
//
// The tablet sheet (and Radix Dialog under it) is its own chunk, fetched as soon as the layout is
// "sheet": desktop and phone never need it, and it kept 3.6 kB out of the inbox's first load
// (review N10).

const loadSheet = () => import("./ThreadSheet");
const ThreadSheet = lazy(() => loadSheet().then((m) => ({ default: m.ThreadSheet })));

export type Layout = "wide" | "sheet" | "phone";

// A row opened from the keyboard (Enter) asks for focus in the thread pane once it shows; a
// mouse click leaves focus on the row so j/k go on from there (review H2).
let threadFocusWanted = false;
export function requestThreadFocus(): void {
  threadFocusWanted = true;
}
export function takeThreadFocus(): boolean {
  const wanted = threadFocusWanted;
  threadFocusWanted = false;
  return wanted;
}

/** From here the thread's context sits in its own panel beside the messages. */
export const CONTEXT_SIDE = "(min-width: 1280px)";

/** True when the thread shows its context in the right-hand panel: wide layout from 1280 px. */
export function useContextSide(layout: Layout): boolean {
  return useMedia(CONTEXT_SIDE) && layout === "wide";
}

export function useLayout(): Layout {
  const wide = useMedia(WIDE);
  const phone = useMedia(PHONE);
  return wide ? "wide" : phone ? "phone" : "sheet";
}

export function SplitView({
  layout,
  list,
  thread,
  open,
  onClose,
  empty,
}: {
  layout: Layout;
  list: ReactNode;
  /** The thread pane (rendered only when `open`). */
  thread: ReactNode;
  open: boolean;
  onClose: () => void;
  /** Desktop, nothing selected. */
  empty: ReactNode;
}) {
  useEffect(() => {
    if (layout === "sheet") void loadSheet();
  }, [layout]);
  if (layout === "wide") {
    return (
      <div
        data-split=""
        className="grid min-h-0 flex-1 grid-cols-[320px_minmax(0,1fr)] grid-rows-[minmax(0,1fr)] min-[1440px]:grid-cols-[360px_minmax(0,1fr)]"
      >
        <div className="flex min-h-0 flex-col border-r border-border">{list}</div>
        <WideThread open={open} thread={thread} empty={empty} />
      </div>
    );
  }
  if (layout === "phone") {
    return open ? <PhoneThread>{thread}</PhoneThread> : <PhoneList>{list}</PhoneList>;
  }
  return (
    <>
      <div className="flex min-w-0 flex-col">{list}</div>
      {open ? (
        <Suspense fallback={null}>
          <ThreadSheet onClose={onClose}>{thread}</ThreadSheet>
        </Suspense>
      ) : null}
    </>
  );
}

function WideThread({
  open,
  thread,
  empty,
}: {
  open: boolean;
  thread: ReactNode;
  empty: ReactNode;
}) {
  const ref = useRef<HTMLElement>(null);
  // The pane stays mounted from thread to thread, so focusing it at the next render is enough.
  useEffect(() => {
    if (open && takeThreadFocus()) ref.current?.focus({ preventScroll: true });
  });
  return (
    <section
      ref={ref}
      aria-label="Thread"
      data-thread-pane=""
      className="flex min-h-0 min-w-0 flex-col outline-none"
      tabIndex={-1}
    >
      {open ? thread : empty}
    </section>
  );
}

// Phone: the thread replaces the list, so the focused row is gone. The thread screen takes focus
// when it opens, and the list puts it back on the row that was open (or its heading) on return.
let lastPhoneThread: { id: string; at: number } | null = null;

function PhoneThread({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    takeThreadFocus();
    const id = location.pathname.split("/").pop() ?? "";
    ref.current?.focus({ preventScroll: true });
    return () => {
      lastPhoneThread = { id, at: Date.now() };
    };
  }, []);
  return (
    <section
      ref={ref}
      aria-label="Thread"
      data-thread-pane=""
      data-thread-screen=""
      tabIndex={-1}
      className="flex min-h-[calc(100dvh-52px)] flex-col outline-none animate-in fade-in-0 slide-in-from-right-6 duration-(--dur-3) ease-(--ease-out)"
    >
      {children}
    </section>
  );
}

function PhoneList({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const from = lastPhoneThread;
    lastPhoneThread = null;
    // Only straight back from the thread, not on a later visit from another screen.
    if (!from || Date.now() - from.at > 1000) return;
    const el = ref.current;
    const target =
      el?.querySelector<HTMLElement>(`li[data-id="${CSS.escape(from.id)}"] [data-row]`) ??
      el?.querySelector<HTMLElement>("h1");
    target?.focus({ preventScroll: true });
  }, []);
  return (
    <div ref={ref} className="flex min-w-0 flex-col">
      {children}
    </div>
  );
}
