import type { LucideIcon } from "lucide-react";
import { type ComponentProps, type ComponentType, useEffect, useRef, useState } from "react";
import { Button } from "#components/ui/button";
import { FINE_POINTER, useMedia } from "#lib/media";

// An icon-only button (restyle design §6.3): the label is required and becomes the accessible
// name, so an unlabelled icon button cannot be written. 36 px drawn, 40 px hit area, 44 px on
// coarse pointers. On fine pointers the label also shows as a tooltip. The tooltip's code is its
// own chunk (§11). Row menus wait for intent so they don’t pull Popper into the inbox at startup.
// Buttons drawn before it arrives get the tooltip then, keeping focus if they had it.

type TooltipWrapper = ComponentType<{
  label: string;
  children: React.ReactElement;
  refocus: React.RefObject<boolean>;
}>;

let Tooltip: TooltipWrapper | null = null;

function useTooltip(fine: boolean): TooltipWrapper | null {
  const [loaded, setLoaded] = useState<TooltipWrapper | null>(() => Tooltip);
  useEffect(() => {
    if (!fine || loaded) return;
    let live = true;
    import("./icon-button-tooltip").then((m) => {
      Tooltip = m.default;
      if (live) setLoaded(() => m.default);
    });
    return () => {
      live = false;
    };
  }, [fine, loaded]);
  return fine ? loaded : null;
}

export type IconButtonProps = Omit<ComponentProps<typeof Button>, "children"> & {
  label: string;
  icon: LucideIcon;
  deferTooltip?: boolean;
};

export function IconButton({
  label,
  icon: Icon,
  deferTooltip = false,
  size = "icon",
  variant = "ghost",
  ...props
}: IconButtonProps) {
  const fine = useMedia(FINE_POINTER);
  const [ready, setReady] = useState(!deferTooltip || Boolean(Tooltip));
  const WithTooltip = useTooltip(fine && ready);
  const focused = useRef(false);
  const button = (
    <Button
      aria-label={label}
      size={size}
      variant={variant}
      {...props}
      onPointerEnter={(e) => {
        setReady(true);
        props.onPointerEnter?.(e);
      }}
      onFocus={(e) => {
        setReady(true);
        focused.current = true;
        props.onFocus?.(e);
      }}
      onBlur={(e) => {
        focused.current = false;
        props.onBlur?.(e);
      }}
    >
      <Icon strokeWidth={1.5} aria-hidden="true" />
    </Button>
  );
  if (!WithTooltip) return button;
  return (
    <WithTooltip label={label} refocus={focused}>
      {button}
    </WithTooltip>
  );
}
