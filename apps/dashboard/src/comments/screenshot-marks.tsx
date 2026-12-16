import { ScanEye } from "lucide-react";
import { Button } from "#components/ui/button";
import { cn } from "#lib/utils";

// What the screenshot figure and the viewer both draw (screenshots design §7.3): the pin at the
// click point (the open status's orange, as the widget's pins and the site; the ink primary would
// hide it on dark pages) and the Highlight toggle.

/**
 * The widget's pin (dashboard design §9.6), its point at the click: the shape's bottom-left
 * corner sits on (x, y).
 */
export function Pin({
  x,
  y,
  className,
}: {
  x: number | string;
  y: number | string;
  className?: string;
}) {
  return (
    <svg
      data-pin=""
      width="18"
      height="18"
      viewBox="0 0 18 18"
      aria-hidden="true"
      focusable="false"
      className={cn("absolute -translate-x-px -translate-y-[17px] drop-shadow-sm", className)}
      style={{
        left: typeof x === "number" ? `${x * 100}%` : x,
        top: typeof y === "number" ? `${y * 100}%` : y,
      }}
    >
      <path
        d="M9 1a8 8 0 0 1 0 16H3a2 2 0 0 1-2-2V9a8 8 0 0 1 8-8z"
        fill="var(--status-open)"
        stroke="var(--background)"
        strokeWidth="1.5"
      />
    </svg>
  );
}

/** "Highlight": shows or hides the box and the pin; on by default, not kept anywhere. */
export function HighlightToggle({
  pressed,
  onPressedChange,
  className,
}: {
  pressed: boolean;
  onPressedChange: (pressed: boolean) => void;
  className?: string;
}) {
  return (
    <Button
      variant="ghost"
      size="sm"
      aria-pressed={pressed}
      onClick={() => onPressedChange(!pressed)}
      className={cn(
        "text-muted-foreground aria-pressed:text-foreground aria-pressed:[&_svg]:text-brand",
        className,
      )}
    >
      <ScanEye strokeWidth={1.5} aria-hidden="true" />
      Highlight
    </Button>
  );
}
