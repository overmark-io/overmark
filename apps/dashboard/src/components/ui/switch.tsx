import { Switch as SwitchPrimitive } from "radix-ui";
import type * as React from "react";
import { cn } from "#lib/utils";

// Switch: 30 × 18, the track `input` off and ink on, a 14 px thumb in the panel colour with a
// small drop; 160 ms on the ease-out curve. `after` widens the hit area to 40 px tall on fine
// pointers and 44 px on coarse ones.

function Switch({
  className,
  size = "default",
  ...props
}: React.ComponentProps<typeof SwitchPrimitive.Root> & {
  size?: "sm" | "default";
}) {
  return (
    <SwitchPrimitive.Root
      data-slot="switch"
      data-size={size}
      className={cn(
        "peer group/switch relative inline-flex shrink-0 items-center rounded-full p-0.5 transition-[background-color,box-shadow] duration-(--dur-2) ease-(--ease-out) outline-hidden after:absolute after:-inset-x-3 data-[size=default]:after:-inset-y-[11px] data-[size=sm]:after:-inset-y-[13px] coarse:data-[size=default]:after:-inset-y-[13px] coarse:data-[size=sm]:after:-inset-y-[15px]",
        "focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background group-has-[:focus-visible]/field-label:ring-0 aria-invalid:ring-2 aria-invalid:ring-destructive",
        "data-[size=default]:h-[18px] data-[size=default]:w-[30px] data-[size=sm]:h-[14px] data-[size=sm]:w-[24px] data-checked:bg-primary data-unchecked:bg-input data-disabled:cursor-not-allowed data-disabled:opacity-50",
        className,
      )}
      {...props}
    >
      <SwitchPrimitive.Thumb
        data-slot="switch-thumb"
        className="pointer-events-none block rounded-full bg-background shadow-[0_1px_2px_oklch(0_0_0/0.2)] transition-transform duration-(--dur-2) ease-(--ease-out) group-data-[size=default]/switch:size-3.5 group-data-[size=sm]/switch:size-2.5 data-checked:translate-x-3 data-unchecked:translate-x-0 group-data-[size=sm]/switch:data-checked:translate-x-2.5"
      />
    </SwitchPrimitive.Root>
  );
}

export { Switch };
