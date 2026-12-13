import type { Screenshot } from "@overmark/shared/types";
import { Download, Minus, Plus, Trash2, X } from "lucide-react";
import {
  type KeyboardEvent,
  type PointerEvent,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { IconButton } from "#components/icon-button";
import { useReturnFocus } from "#components/return-focus";
import { Button } from "#components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "#components/ui/dialog";
import { Kbd } from "#components/ui/kbd";
import { fileSize } from "#lib/bytes";
import { cn } from "#lib/utils";
import {
  fitView,
  panBy,
  placeBox,
  type Size,
  type View,
  ZOOM_STEP,
  zoomBy,
  zoomTo,
} from "#lib/zoom";
import { downloadName } from "./screenshot";
import { HighlightToggle, Pin } from "./screenshot-marks";

// The screenshot at full size (screenshots design §7.3): a Radix Dialog, full screen on phones,
// up to 1600 px wide otherwise. Fit (the start), 100 %, zoom in and out in 1.25× steps between
// 0.25× and 8×, wheel and pinch zoom around the pointer, drag to pan, double-click switches
// between fit and 100 %. Keys: + − 0 1 and the arrows; Escape closes (Radix). The highlight is
// drawn over the transformed image in stage pixels, so its ring stays 2 px at any zoom. Download
// is a same-origin link; "Remove screenshot…" when the reader may manage the comment.

export interface ScreenshotViewerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  screenshot: Screenshot;
  src: string;
  alt: string;
  commentId: string;
  highlight: boolean;
  onHighlightChange: (on: boolean) => void;
  onRemove?: () => void;
}

const PAN_STEP = 48;

export function ScreenshotViewer({
  open,
  onOpenChange,
  screenshot: s,
  src,
  alt,
  commentId,
  highlight,
  onHighlightChange,
  onRemove,
}: ScreenshotViewerProps) {
  // Back to what opened it; when that is gone (the screenshot was just removed), the thread's
  // "More actions".
  const returnFocus = useReturnFocus(open, () =>
    document.querySelector<HTMLElement>("[data-thread] [aria-label='More actions']"),
  );
  const close = useRef<HTMLButtonElement>(null);
  // An icon button's tooltip is its own Radix layer and takes the first Escape; here one Escape
  // closes the viewer, tooltip or not (review R14). Registered when the viewer opens, so before
  // any tooltip's own capture listener, and so it still sees the tooltip open.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (
        e.key === "Escape" &&
        document.querySelector("[data-slot=tooltip-content]:not([data-state=closed])")
      ) {
        onOpenChange(false);
      }
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [open, onOpenChange]);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        showCloseButton={false}
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          close.current?.focus();
        }}
        onCloseAutoFocus={returnFocus}
        className={cn(
          // Phone: the whole screen.
          "top-0 h-dvh max-h-none rounded-none pb-0",
          // From 640 px: centred, nearly the viewport.
          "sm:h-[min(92dvh,1200px)] sm:max-h-none sm:w-[min(96vw,1600px)] sm:max-w-none sm:rounded-xl",
        )}
      >
        <Stage
          screenshot={s}
          src={src}
          alt={alt}
          commentId={commentId}
          highlight={highlight}
          onHighlightChange={onHighlightChange}
          onRemove={onRemove}
          closeRef={close}
        />
      </DialogContent>
    </Dialog>
  );
}

function Stage({
  screenshot: s,
  src,
  alt,
  commentId,
  highlight,
  onHighlightChange,
  onRemove,
  closeRef,
}: Omit<ScreenshotViewerProps, "open" | "onOpenChange"> & {
  closeRef: RefObject<HTMLButtonElement | null>;
}) {
  const img: Size = { w: s.width, h: s.height };
  const stage = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState<Size | null>(null);
  const [view, setView] = useState<View | null>(null);
  // "fit" follows the stage's size; "free" keeps the reader's zoom and position.
  const fitted = useRef(true);
  const [animate, setAnimate] = useState(false);
  const viewRef = useRef(view);
  viewRef.current = view;
  const boxRef = useRef(box);
  boxRef.current = box;

  useLayoutEffect(() => {
    const el = stage.current;
    if (!el) return;
    // The layout size, not getBoundingClientRect(): that one includes the dialog's opening
    // zoom-in (scale 0.97), so a fit taken mid-animation came out 3 % small and jumped when a
    // later resize measured again (CI run 45792740942, WebKit).
    const measure = () => {
      const next = { w: el.clientWidth, h: el.clientHeight };
      setBox(next);
      const size = { w: s.width, h: s.height };
      setView((v) => (!v || fitted.current ? fitView(size, next) : panBy(v, 0, 0, size, next)));
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [s.width, s.height]);

  /** Applies a change to the view; `smooth` for buttons and keys, never while dragging. */
  const update = useCallback((fn: (v: View, b: Size) => View, smooth = false, fit = false) => {
    const v = viewRef.current;
    const b = boxRef.current;
    if (!v || !b) return;
    fitted.current = fit;
    setAnimate(smooth);
    setView(fn(v, b));
  }, []);

  const zoomIn = () => update((v, b) => zoomBy(v, ZOOM_STEP, img, b), true);
  const zoomOut = () => update((v, b) => zoomBy(v, 1 / ZOOM_STEP, img, b), true);
  const fit = () => update((_, b) => fitView(img, b), true, true);
  const actual = (at?: { x: number; y: number }) =>
    update((v, b) => zoomTo(v, 1, at ?? { x: b.w / 2, y: b.h / 2 }, img, b), true);

  // Wheel and trackpad pinch: needs a non-passive listener to keep the page from scrolling.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `update` is stable; the image size is fixed.
  useEffect(() => {
    const el = stage.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      const at = { x: e.clientX - r.left, y: e.clientY - r.top };
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? r.height : 1;
      // Pinch on a trackpad arrives as a wheel with ctrlKey and small deltas: zoom faster.
      const factor = Math.exp(-e.deltaY * unit * (e.ctrlKey ? 0.01 : 0.002));
      update((v, b) => zoomTo(v, v.scale * factor, at, img, b));
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [update]);

  // Drag to pan with one pointer, pinch with two.
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const pinch = useRef<{ dist: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  const local = (e: PointerEvent) => {
    const r = stage.current?.getBoundingClientRect();
    return { x: e.clientX - (r?.left ?? 0), y: e.clientY - (r?.top ?? 0) };
  };
  const onPointerDown = (e: PointerEvent) => {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    pointers.current.set(e.pointerId, local(e));
    if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()] as [
        { x: number; y: number },
        { x: number; y: number },
      ];
      pinch.current = { dist: Math.hypot(a.x - b.x, a.y - b.y) };
    }
    setDragging(true);
  };
  const onPointerMove = (e: PointerEvent) => {
    const prev = pointers.current.get(e.pointerId);
    if (!prev) return;
    const now = local(e);
    pointers.current.set(e.pointerId, now);
    if (pointers.current.size >= 2 && pinch.current) {
      const [a, b] = [...pointers.current.values()] as [
        { x: number; y: number },
        { x: number; y: number },
      ];
      const dist = Math.hypot(a.x - b.x, a.y - b.y);
      const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      const factor = pinch.current.dist ? dist / pinch.current.dist : 1;
      pinch.current = { dist };
      update((v, bx) => zoomTo(v, v.scale * factor, mid, img, bx));
      return;
    }
    update((v, bx) => panBy(v, now.x - prev.x, now.y - prev.y, img, bx));
  };
  const onPointerUp = (e: PointerEvent) => {
    pointers.current.delete(e.pointerId);
    if (pointers.current.size < 2) pinch.current = null;
    if (pointers.current.size === 0) setDragging(false);
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const step = e.shiftKey ? PAN_STEP * 4 : PAN_STEP;
    const pan = (dx: number, dy: number) => () => update((v, b) => panBy(v, dx, dy, img, b), true);
    let run: (() => void) | null = null;
    switch (e.key) {
      case "+":
      case "=":
        run = zoomIn;
        break;
      case "-":
      case "−":
      case "_":
        run = zoomOut;
        break;
      case "0":
        run = fit;
        break;
      case "1":
        run = () => actual();
        break;
      case "ArrowLeft":
        run = pan(step, 0);
        break;
      case "ArrowRight":
        run = pan(-step, 0);
        break;
      case "ArrowUp":
        run = pan(0, step);
        break;
      case "ArrowDown":
        run = pan(0, -step);
        break;
    }
    if (!run) return;
    e.preventDefault();
    run();
  };

  const scale = view?.scale ?? 1;
  const percent = `${Math.round(scale * 100)} %`;
  const name = downloadName(commentId, s);
  const hl = view && highlight && s.highlight ? placeBox(view, img, s.highlight) : null;
  const pt =
    view && highlight && s.point
      ? { x: view.x + s.point.x * img.w * view.scale, y: view.y + s.point.y * img.h * view.scale }
      : null;
  const motion = animate && !dragging;

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: the keys are shortcuts for the buttons below; the dialog holds focus.
    <div className="flex min-h-0 flex-1 flex-col" onKeyDown={onKeyDown}>
      <header className="flex min-h-14 flex-none flex-wrap items-center gap-x-2 gap-y-1 border-b border-border px-3 py-2 sm:px-4">
        <div className="flex min-w-0 flex-1 flex-col">
          <DialogTitle className="pt-0 text-control">Screenshot</DialogTitle>
          <DialogDescription className="text-meta tabular-nums">
            <span className="sr-only">{alt}. </span>
            {s.width} × {s.height} · {fileSize(s.size)}
          </DialogDescription>
        </div>
        <DialogClose asChild>
          <Button ref={closeRef} variant="ghost" size="icon" aria-label="Close">
            <X strokeWidth={1.5} aria-hidden="true" />
          </Button>
        </DialogClose>
      </header>

      {/* biome-ignore lint/a11y/noStaticElementInteractions: drag, pinch and double-click repeat the zoom buttons and keys below for pointers. */}
      <div
        ref={stage}
        data-stage=""
        className={cn(
          "relative isolate min-h-0 flex-1 touch-none overflow-hidden bg-canvas select-none",
          dragging ? "cursor-grabbing" : "cursor-grab",
        )}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onDoubleClick={(e) => {
          const at = local(e as unknown as PointerEvent);
          if (fitted.current) actual(at);
          else fit();
        }}
      >
        {view ? (
          <img
            src={src}
            alt={alt}
            width={s.width}
            height={s.height}
            draggable={false}
            decoding="async"
            data-zoom={scale.toFixed(4)}
            className={cn(
              "absolute top-0 left-0 max-w-none origin-top-left shadow-1",
              motion && "transition-transform duration-150 ease-out motion-reduce:transition-none",
            )}
            style={{
              width: s.width,
              height: s.height,
              transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})`,
            }}
          />
        ) : null}
        {hl ? (
          <span
            aria-hidden="true"
            data-highlight=""
            className={cn(
              "pointer-events-none absolute rounded-[2px] ring-2 ring-brand",
              motion &&
                "transition-[left,top,width,height] duration-150 ease-out motion-reduce:transition-none",
            )}
            style={{ left: hl.left, top: hl.top, width: hl.width, height: hl.height }}
          />
        ) : null}
        {pt ? (
          <Pin
            x={`${pt.x}px`}
            y={`${pt.y}px`}
            className={cn(
              "pointer-events-none",
              motion && "transition-[left,top] duration-150 ease-out motion-reduce:transition-none",
            )}
          />
        ) : null}
      </div>

      <footer className="flex flex-none flex-wrap items-center gap-x-1 gap-y-2 border-t border-border px-3 pt-2 pb-[calc(8px+env(safe-area-inset-bottom))] sm:px-4 sm:pb-2">
        <div className="flex items-center gap-0.5">
          <IconButton label="Zoom out" icon={Minus} onClick={zoomOut} />
          <output
            aria-live="polite"
            className="inline-block w-14 text-center text-meta text-muted-foreground tabular-nums max-sm:sr-only"
          >
            {percent}
          </output>
          <IconButton label="Zoom in" icon={Plus} onClick={zoomIn} />
          <Button variant="ghost" size="sm" onClick={fit} aria-pressed={fitted.current}>
            Fit
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => actual()}
            aria-pressed={Math.abs(scale - 1) < 0.001}
          >
            100 %
          </Button>
        </div>
        {s.highlight || s.point ? (
          <HighlightToggle pressed={highlight} onPressedChange={onHighlightChange} />
        ) : null}
        <span className="hidden min-w-0 flex-1 items-center gap-1.5 text-meta text-muted-foreground lg:fine:flex">
          <Kbd>+</Kbd>
          <Kbd>−</Kbd> zoom
          <Kbd className="ml-1.5">0</Kbd> fit
          <Kbd className="ml-1.5">1</Kbd> 100 %<Kbd className="ml-1.5">←</Kbd>
          <Kbd>→</Kbd> move
        </span>
        <span className="min-w-0 flex-1 lg:fine:hidden" />
        <div className="ml-auto flex items-center gap-1">
          {onRemove ? (
            <Button variant="ghost" size="sm" onClick={onRemove} className="text-destructive">
              <Trash2 strokeWidth={1.5} aria-hidden="true" className="text-destructive!" />
              <span className="max-sm:sr-only">Remove screenshot…</span>
            </Button>
          ) : null}
          <Button asChild variant="secondary" size="sm">
            <a href={src} download={name}>
              <Download strokeWidth={1.5} aria-hidden="true" />
              Download
            </a>
          </Button>
        </div>
      </footer>
    </div>
  );
}

export default ScreenshotViewer;
