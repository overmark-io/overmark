import { ToggleGroup as ToggleGroupPrimitive } from "radix-ui";
import type * as React from "react";
import { cn } from "#lib/utils";

// ToggleGroup as a segmented control: a muted track, radius 7, 2 px padding; the active item is
// the raised pill (panel colour + shadow-1). Items share the width (`flex-auto min-w-0`), sized
// by their words; 28 px drawn inside a 32 px track, the hit area 40 px (44 px coarse) through
// `::before`. The colour change is a transition, no measured thumb. Buttons with `aria-pressed`
// in a `role="group"` (Radix 1.8.1 writes `toolbar` for `type="multiple"`; a two-to-four item
// filter is a group, so the role is set here, deviation B).

function ToggleGroup({
  className,
  ...props
}: React.ComponentProps<typeof ToggleGroupPrimitive.Root>) {
  return (
    <ToggleGroupPrimitive.Root
      data-slot="toggle-group"
      role="group"
      className={cn(
        "@container/segments flex w-full min-w-0 gap-0.5 rounded-md bg-muted p-0.5",
        className,
      )}
      {...props}
    />
  );
}

function ToggleGroupItem({
  className,
  ...props
}: React.ComponentProps<typeof ToggleGroupPrimitive.Item>) {
  return (
    <ToggleGroupPrimitive.Item
      data-slot="toggle-group-item"
      className={cn(
        "relative inline-flex h-7 min-w-0 flex-auto items-center justify-center gap-1.5 rounded-sm px-2 text-control whitespace-nowrap text-muted-foreground outline-hidden select-none",
        "transition-[color,background-color,box-shadow] duration-(--dur-3) ease-(--ease-out) before:absolute before:inset-x-0 before:-inset-y-1.5 before:content-[''] coarse:before:-inset-y-2",
        "hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
        "data-[state=on]:bg-background data-[state=on]:text-foreground data-[state=on]:shadow-1",
        "disabled:pointer-events-none disabled:text-faint",
        className,
      )}
      {...props}
    />
  );
}

export { ToggleGroup, ToggleGroupItem };
