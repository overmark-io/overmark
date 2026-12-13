import type { Comment } from "@overmark/shared";
import { useEffect, useRef, useState } from "preact/hooks";
import type { LocalComment } from "../app/state";
import { useStore } from "../core/store";
import * as S from "../core/strings";
import { markerOf } from "../ui/Body";
import { useApp } from "../ui/context";
import { IconCheck } from "../ui/icons";
import { Row } from "../ui/Panel";
import { onEscape, roveIndex, usePart } from "../ui/part";

// Pins (widget design §6.4, §6.5, §10.6). Preact renders the buttons once, keyed by thread id;
// the tracker sets their `transform` and `visibility` in its pass. One tab stop for the group,
// ← → move by number, Enter opens.

/** A node the tracker positions on `source`'s point while it is mounted. */
function usePlaced<T extends HTMLElement>(key: string, source = key, kind?: "cluster") {
  const part = usePart();
  const ref = useRef<T>(null);
  useEffect(() => {
    part.tracker.place(key, ref.current, source, kind);
    return () => part.tracker.place(key, null);
  }, [key]);
  return ref;
}

/** "Comment 3 by Anna Smith, guest, in progress, 2 replies, unread" (§6.4). */
const pinLabel = (c: Comment, n: number) =>
  S.pinLabel(
    n,
    c.author.name,
    markerOf(c.author.type)?.toLowerCase() ?? null,
    S.statusWord(c.status),
    c.replyCount,
    c.unread === true,
  );

function Pin({
  c,
  n,
  selected,
  active,
  onFocus,
}: {
  c: Comment;
  n: number;
  selected: boolean;
  active: boolean;
  onFocus(): void;
}) {
  const part = usePart();
  const ref = usePlaced<HTMLButtonElement>(c.id);
  return (
    <button
      ref={ref}
      type="button"
      class={`pin s-${c.status}${selected ? " selected" : ""}`}
      data-pin={c.id}
      aria-label={pinLabel(c, n)}
      aria-expanded={selected}
      tabIndex={active ? 0 : -1}
      onFocus={onFocus}
      onClick={() => part.openThread(c.id, { fromPin: true })}
    >
      <span class="pin-face">{c.status === "resolved" ? <IconCheck /> : n}</span>
      {c.unread && <span class="pin-unread" aria-hidden="true" />}
    </button>
  );
}

function LocalPin({ l }: { l: LocalComment }) {
  const part = usePart();
  const ref = usePlaced<HTMLButtonElement>(l.id);
  return (
    <button
      ref={ref}
      type="button"
      class={`pin ${l.state === "failed" ? "s-failed" : "s-pending"}`}
      aria-label={l.state === "failed" ? S.failedPin : S.sendingPin}
      tabIndex={-1}
      onClick={() => part.openLocal(l.id)}
    >
      <span class="pin-face">
        {l.state === "failed" ? "!" : <span class="pin-spin" aria-hidden="true" />}
      </span>
    </button>
  );
}

/** The pin of the element being commented on, while the composer is open. */
function DraftPin() {
  const ref = usePlaced<HTMLSpanElement>("draft");
  return (
    <span ref={ref} class="pin s-pending" role="img" aria-label={S.pendingPin}>
      <span class="pin-face" />
    </span>
  );
}

function ClusterBadge({ first, members }: { first: string; members: string[] }) {
  const part = usePart();
  const app = useApp();
  const ref = usePlaced<HTMLButtonElement>(`cluster:${first}`, first, "cluster");
  const listRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const threads = useStore(app.store, (s) => s.page.threads);
  const order = useStore(app.store, (s) => s.page.order);
  useEffect(() => {
    if (!open) return;
    part.follow(`cluster:${first}`, listRef.current, () => part.tracker.point(first));
    listRef.current?.querySelector<HTMLElement>(".row")?.focus();
    return () => part.follow(`cluster:${first}`, null, () => null);
  }, [open]);
  return (
    <>
      <button
        ref={ref}
        type="button"
        class="cluster"
        aria-label={S.clusterLabel(members.length)}
        aria-expanded={open}
        tabIndex={-1}
        onClick={() => setOpen(!open)}
      >
        {members.length}
      </button>
      {open && (
        <div
          ref={listRef}
          class="cluster-list layer surface"
          role="dialog"
          aria-modal="false"
          aria-label={S.clusterLabel(members.length)}
          onKeyDown={onEscape(() => {
            setOpen(false);
            ref.current?.focus();
          })}
        >
          {members.map((id) => {
            const c = threads.get(id);
            return c ? (
              <Row
                key={id}
                c={c}
                n={order.indexOf(id) + 1}
                onOpen={() => {
                  setOpen(false);
                  part.openThread(id, { fromPin: true });
                }}
              />
            ) : null;
          })}
        </div>
      )}
    </>
  );
}

export function PinLayer() {
  const app = useApp();
  const part = usePart();
  const page = useStore(app.store, (s) => s.page);
  const anchors = useStore(app.store, (s) => s.anchors);
  const showResolved = useStore(app.store, (s) => s.ui.showResolved);
  const visible = useStore(app.store, (s) => s.ui.pinsVisible);
  const selected = useStore(app.store, (s) => s.thread.id);
  const composing = useStore(app.store, (s) => s.composer?.target === "pick");
  const clusters = useStore(app.store, (s) => s.clusters);
  const [active, setActive] = useState<string | null>(null);
  const groupRef = useRef<HTMLDivElement>(null);

  const pins = page.order.flatMap((id, i) => {
    const c = page.threads.get(id);
    if (!c?.anchor || c.exactPage === false) return [];
    if (c.status === "resolved" && !showResolved) return [];
    const st = anchors.get(id);
    if (st !== "attached" && st !== "hidden") return [];
    return [{ c, n: i + 1 }];
  });
  const current = active && pins.some((p) => p.c.id === active) ? active : (pins[0]?.c.id ?? null);

  const onKeyDown = (e: KeyboardEvent) => {
    // From the focused pin, not from state: two quick keys arrive before the next render.
    const focused = (e.target as HTMLElement).getAttribute("data-pin");
    const i = pins.findIndex((p) => p.c.id === focused);
    const to = i < 0 ? undefined : roveIndex(e.key, i, pins.length);
    const id = to === undefined ? null : pins[to]?.c.id;
    if (!id) return;
    e.preventDefault();
    setActive(id);
    groupRef.current?.querySelector<HTMLElement>(`[data-pin="${id}"]`)?.focus();
    // Off-screen pins are hidden: bring the element into view so the focused pin is visible.
    const el = part.tracker.element(id);
    const pt = part.tracker.point(id);
    if (el && pt && !pt.visible)
      el.scrollIntoView({ block: "center", behavior: part.reducedMotion() ? "auto" : "smooth" });
  };

  if (!visible) return null;
  return (
    // biome-ignore lint/a11y/useSemanticElements: a group of buttons (§10.6), not a form fieldset
    <div class="pins" role="group" aria-label={S.pinsGroup} ref={groupRef} onKeyDown={onKeyDown}>
      {pins.map(({ c, n }) => (
        <Pin
          key={c.id}
          c={c}
          n={n}
          selected={selected === c.id}
          active={current === c.id}
          onFocus={() => setActive(c.id)}
        />
      ))}
      {page.local.map((l) => (l.el ? <LocalPin key={l.id} l={l} /> : null))}
      {composing && <DraftPin />}
      {clusters.map((cl) => (
        <ClusterBadge key={cl.first} first={cl.first} members={cl.members} />
      ))}
    </div>
  );
}
