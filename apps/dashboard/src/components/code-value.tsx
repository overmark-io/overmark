import { Check, Copy } from "lucide-react";
import { useRef } from "react";
import { Button } from "#components/ui/button";
import { useScrollFocusable } from "#hooks/use-scroll-focusable";
import { cn } from "#lib/utils";
import { copyMessage, useCopied } from "./use-copied";

// A value as code (restyle design §8.2): a bordered code surface in the mono face, wrapping
// selectors and XPaths inside the column (`overflow-wrap: anywhere`: words stay whole where they
// fit, a long selector breaks where it must), scrolling inside
// for very long values (never the page), with an optional copy button in its corner. The value
// is a text child, never HTML.

export function CodeValue({
  children,
  copyLabel,
  className,
  maxHeight = "max-h-40",
}: {
  children: string;
  /** "Copy selector", "Copy XPath"; omitted: no copy button. */
  copyLabel?: string;
  className?: string;
  maxHeight?: string;
}) {
  const { state, copy } = useCopied(children);
  const box = useRef<HTMLDivElement>(null);
  const tabIndex = useScrollFocusable(box);
  return (
    <div className={cn("relative min-w-0", className)}>
      <div
        ref={box}
        tabIndex={tabIndex}
        className={cn(
          "outline-hidden focus-visible:ring-2 focus-visible:ring-ring",
          "overflow-auto rounded-md bg-muted px-2.5 py-1.5 font-mono text-code [overflow-wrap:anywhere] whitespace-pre-wrap text-foreground",
          maxHeight,
          // On touch the 44 px copy button needs a 44 px row, or the targets of two stacked
          // values overlap (review N3).
          copyLabel && "pr-11 coarse:min-h-11 coarse:pr-12",
        )}
        dir="ltr"
      >
        {children}
      </div>
      {copyLabel ? (
        <>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={copyLabel}
            onClick={() => void copy()}
            className="absolute top-1 right-1 coarse:top-0 coarse:right-0 coarse:size-11 [&_svg]:text-muted-foreground"
          >
            {state === "copied" ? (
              <Check strokeWidth={1.5} className="text-ok!" />
            ) : (
              <Copy strokeWidth={1.5} />
            )}
          </Button>
          <span className="sr-only" role="status" aria-live="polite">
            {copyMessage(state)}
          </span>
        </>
      ) : null}
    </div>
  );
}
