import { cn } from "#lib/utils";

// Skeleton: the `accent` fill, radius 5, shaped by the caller to the real row's size. It fades in
// after 150 ms, so a fast load never flashes, then a 1.4 s sheen sweeps across it; under reduced
// motion both stop (the global 1 ms rule) and it stays static.

function Skeleton({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="skeleton"
      aria-hidden="true"
      className={cn("skeleton rounded-sm bg-accent", className)}
      {...props}
    />
  );
}

export { Skeleton };
