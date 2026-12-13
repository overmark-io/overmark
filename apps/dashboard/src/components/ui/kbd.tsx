import { cn } from "#lib/utils";

// Kbd: 18 px, radius 4, the muted fill with a 0.5 px ring, the system monospace at 11 px.
// Decorative where the words say the same.

function Kbd({ className, ...props }: React.ComponentProps<"kbd">) {
  return (
    <kbd
      data-slot="kbd"
      className={cn(
        "inline-flex h-[18px] w-fit min-w-[18px] items-center justify-center gap-1 rounded-xs bg-muted px-1 font-mono text-[11px] leading-none font-medium tracking-normal text-muted-foreground shadow-[0_0_0_0.5px_var(--border)] select-none",
        className,
      )}
      {...props}
    />
  );
}

function KbdGroup({ className, ...props }: React.ComponentProps<"span">) {
  return (
    <span
      data-slot="kbd-group"
      className={cn("inline-flex items-center gap-1", className)}
      {...props}
    />
  );
}

export { Kbd, KbdGroup };
