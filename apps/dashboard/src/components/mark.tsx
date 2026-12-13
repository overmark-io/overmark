import { cn } from "#lib/utils";

// The product mark: the widget's pin shape in Overmark blue, the one colour that carries from the
// widget into the dashboard. `ticked` draws corner ticks around it.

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
      viewBox="0 0 18 18"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M9 1a8 8 0 0 1 0 16H3a2 2 0 0 1-2-2V9a8 8 0 0 1 8-8z" fill="var(--brand)" />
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
      <span>Overmark</span>
    </span>
  );
}
