import { mark, wordmark } from "@overmark/shared/brand";
import { cn } from "#lib/utils";

export function Mark({
  size = 18,
  className,
  ticked,
}: {
  size?: number;
  className?: string;
  ticked?: boolean;
}) {
  const svg = (
    <svg
      className={cn("mark flex-none", !ticked && className)}
      width={size}
      height={size}
      viewBox={mark.viewBox}
      aria-hidden="true"
      focusable="false"
    >
      <path fill="currentColor" fillRule="evenodd" d={mark.ring} />
      <path fill="var(--signal)" d={mark.pin} />
    </svg>
  );
  if (!ticked) return svg;
  return (
    <span aria-hidden="true" className={cn("ticks inline-flex flex-none p-2", className)}>
      {svg}
    </span>
  );
}

export function Wordmark({ className }: { className?: string }) {
  return (
    <span className={cn("wordmark inline-flex items-center gap-2 text-foreground", className)}>
      <Mark />
      <span>{wordmark.name}</span>
    </span>
  );
}
