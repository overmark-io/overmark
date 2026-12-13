import type { Screenshot } from "@overmark/shared/types";
import { Maximize2 } from "lucide-react";
import { lazy, Suspense, useState } from "react";
import { IconButton } from "#components/icon-button";
import { Note } from "#components/note";
import { Button } from "#components/ui/button";
import { fileSize } from "#lib/bytes";
import { percentBox, screenshotAlt, screenshotPath } from "./screenshot";
import { HighlightToggle, Pin } from "./screenshot-marks";

// The comment's screenshot in the context card (screenshots design §7.3): the image at its own
// aspect ratio (no layout shift while it loads), the pinned element's box and the pin drawn over
// it from the stored fractions, a caption with size, the Highlight toggle and "Open screenshot".
// The viewer is its own chunk, fetched when the figure is first pointed at or opened.

const loadViewer = () => import("./ScreenshotViewer");
const ScreenshotViewer = lazy(loadViewer);

/** Tallest the figure is drawn, in CSS pixels; wider images get narrower to keep the ratio. */
const MAX_HEIGHT = 360;

export interface ScreenshotFigureProps {
  screenshot: Screenshot;
  commentId: string;
  pageTitle: string | null;
  urlPath: string;
  /** Opens the remove confirmation; omitted when the reader may not remove it. */
  onRemove?: () => void;
}

export function ScreenshotFigure({
  screenshot: s,
  commentId,
  pageTitle,
  urlPath,
  onRemove,
}: ScreenshotFigureProps) {
  const [highlight, setHighlight] = useState(true);
  const [open, setOpen] = useState(false);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const path = screenshotPath(s);
  // A retry asks again under another URL so the browser does not reuse the failed answer; the
  // server ignores the query.
  const src = attempt ? `${path}?r=${attempt}` : path;
  const alt = screenshotAlt({ pageTitle, urlPath });
  const marks = Boolean(s.highlight || s.point);

  return (
    <figure className="m-0 flex min-w-0 flex-col gap-1" data-screenshot={s.id}>
      {failed ? (
        <Note tone="error" role="alert">
          <span className="inline-flex flex-wrap items-baseline gap-x-2">
            Couldn’t load the screenshot.
            <Button
              variant="link"
              onClick={() => {
                setFailed(false);
                setAttempt((n) => n + 1);
              }}
            >
              Retry
            </Button>
          </span>
        </Note>
      ) : (
        // Out of the tab order: "Open screenshot" below does the same for the keyboard, so one
        // tab stop opens the viewer, not two (review R15). The click stays.
        <button
          type="button"
          tabIndex={-1}
          onClick={() => setOpen(true)}
          onPointerEnter={() => void loadViewer()}
          onFocus={() => void loadViewer()}
          className="group/shot relative block w-full cursor-zoom-in overflow-hidden rounded-lg bg-muted outline-hidden after:pointer-events-none after:absolute after:inset-0 after:rounded-[inherit] after:shadow-[inset_0_0_0_1px_color-mix(in_oklch,var(--foreground)_12%,transparent)] after:content-[''] focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
          style={{
            aspectRatio: `${s.width} / ${s.height}`,
            maxWidth: `min(100%, ${(MAX_HEIGHT * s.width) / s.height}px)`,
          }}
        >
          <img
            key={src}
            src={src}
            alt={alt}
            width={s.width}
            height={s.height}
            loading="lazy"
            decoding="async"
            draggable={false}
            onError={() => setFailed(true)}
            className="block size-full object-contain"
          />
          {highlight ? <Marks screenshot={s} /> : null}
        </button>
      )}
      <figcaption className="-mr-1.5 flex min-w-0 flex-wrap items-center gap-x-0.5 gap-y-1 text-meta text-muted-foreground">
        <span className="tabular-nums">
          {s.width} × {s.height} · {fileSize(s.size)}
        </span>
        <span className="min-w-0 flex-1" />
        {marks && !failed ? (
          <HighlightToggle pressed={highlight} onPressedChange={setHighlight} />
        ) : null}
        {!failed ? (
          <IconButton
            label="Open screenshot"
            icon={Maximize2}
            size="icon-sm"
            onClick={() => setOpen(true)}
          />
        ) : null}
      </figcaption>
      {open ? (
        <Suspense fallback={null}>
          <ScreenshotViewer
            open={open}
            onOpenChange={setOpen}
            screenshot={s}
            src={src}
            alt={alt}
            commentId={commentId}
            highlight={highlight}
            onHighlightChange={setHighlight}
            onRemove={onRemove}
          />
        </Suspense>
      ) : null}
    </figure>
  );
}

/** The pinned element's box and the pin, positioned in percentages of the image. */
function Marks({ screenshot: s }: { screenshot: Screenshot }) {
  return (
    <span aria-hidden="true" className="pointer-events-none absolute inset-0">
      {s.highlight ? (
        <span
          data-highlight=""
          className="absolute rounded-[2px] shadow-[0_0_0_9999px_oklch(0_0_0/0.18)] ring-2 ring-brand"
          style={percentBox(s.highlight)}
        />
      ) : null}
      {s.point ? <Pin x={s.point.x} y={s.point.y} /> : null}
    </span>
  );
}
