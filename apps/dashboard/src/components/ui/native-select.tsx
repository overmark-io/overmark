import { ChevronDownIcon } from "lucide-react";
import type * as React from "react";
import { cn } from "#lib/utils";

// Native select with the text field's look; Radix Select stays out. A <select> takes no
// `::before`, so the drawn box (32 px, `sm` 28 px) is a layer under a transparent select that is
// itself 40 px tall (44 px on coarse pointers): the hit area is the control, the look is the
// field's. Focus, invalid and disabled reach the layer through `peer`.

type NativeSelectProps = Omit<React.ComponentProps<"select">, "size"> & {
  size?: "sm" | "default";
};

function NativeSelect({ className, size = "default", ...props }: NativeSelectProps) {
  return (
    <div
      className={cn(
        "group/native-select relative h-8 w-full data-[size=sm]:h-7 coarse:h-11 coarse:data-[size=sm]:h-11",
        className,
      )}
      data-slot="native-select-wrapper"
      data-size={size}
    >
      <select
        data-slot="native-select"
        data-size={size}
        className="peer absolute inset-x-0 top-1/2 z-[1] h-10 w-full min-w-0 -translate-y-1/2 appearance-none rounded-md border-0 bg-transparent pr-8 pl-2.5 text-body text-foreground outline-hidden coarse:h-11 coarse:text-entry disabled:cursor-not-allowed disabled:text-faint"
        {...props}
      />
      <span
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 rounded-md border border-input bg-background transition-[border-color,box-shadow] duration-(--dur-1) peer-hover:not-peer-focus-visible:border-muted-foreground peer-focus-visible:border-ring peer-focus-visible:shadow-[0_0_0_3px_color-mix(in_oklch,var(--ring)_20%,transparent)] peer-disabled:bg-muted peer-aria-invalid:border-destructive"
      />
      <ChevronDownIcon
        strokeWidth={1.5}
        className="pointer-events-none absolute top-1/2 right-2.5 z-[2] size-4 -translate-y-1/2 text-faint select-none"
        aria-hidden="true"
        data-slot="native-select-icon"
      />
    </div>
  );
}

function NativeSelectOption({ className, ...props }: React.ComponentProps<"option">) {
  return (
    <option
      data-slot="native-select-option"
      className={cn("bg-[Canvas] text-[CanvasText]", className)}
      {...props}
    />
  );
}

function NativeSelectOptGroup({ className, ...props }: React.ComponentProps<"optgroup">) {
  return (
    <optgroup
      data-slot="native-select-optgroup"
      className={cn("bg-[Canvas] text-[CanvasText]", className)}
      {...props}
    />
  );
}

export { NativeSelect, NativeSelectOptGroup, NativeSelectOption };
