import { Avatar as AvatarPrimitive } from "radix-ui";
import type * as React from "react";
import { cn } from "#lib/utils";

// Avatar without an image: there are no remote images, initials only. People are round; the soft
// tint comes from the caller (PersonAvatar hashes it). Initials never under 11 px.

function Avatar({ className, ...props }: React.ComponentProps<typeof AvatarPrimitive.Root>) {
  return (
    <AvatarPrimitive.Root
      data-slot="avatar"
      className={cn(
        "relative flex size-6 shrink-0 overflow-hidden rounded-full select-none",
        className,
      )}
      {...props}
    />
  );
}

function AvatarFallback({
  className,
  ...props
}: React.ComponentProps<typeof AvatarPrimitive.Fallback>) {
  return (
    <AvatarPrimitive.Fallback
      data-slot="avatar-fallback"
      className={cn(
        "flex size-full items-center justify-center rounded-[inherit] text-[11px] leading-none font-medium tracking-normal",
        className,
      )}
      {...props}
    />
  );
}

export { Avatar, AvatarFallback };
