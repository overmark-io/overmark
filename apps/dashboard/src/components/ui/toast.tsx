import { Toast as ToastPrimitive } from "radix-ui";
import type * as React from "react";
import { cn } from "#lib/utils";

// Toast on the Radix primitive, styled by hand: no Sonner (it injects a <style> the CSP refuses).
// Bottom right, up to 360 px, the popover surface with shadow-2 and radius 10, 13 px text, an
// optional ghost action. Enters from below in 220 ms on the ease-out curve, exits in 130 ms;
// swipe right to dismiss. No spring, no hover fan.

const ToastProvider = ToastPrimitive.Provider;

function ToastViewport({
  className,
  ...props
}: React.ComponentProps<typeof ToastPrimitive.Viewport>) {
  return (
    <ToastPrimitive.Viewport
      data-slot="toast-viewport"
      className={cn(
        "fixed inset-x-0 bottom-0 z-(--z-toast) m-0 flex list-none flex-col items-center gap-2 p-4 pb-[max(1rem,env(safe-area-inset-bottom))] outline-hidden lg:inset-x-auto lg:right-0 lg:items-end",
        className,
      )}
      {...props}
    />
  );
}

function Toast({ className, ...props }: React.ComponentProps<typeof ToastPrimitive.Root>) {
  return (
    <ToastPrimitive.Root
      data-slot="toast"
      className={cn(
        "pointer-events-auto flex min-h-10 w-full max-w-[360px] items-center gap-3 rounded-lg bg-popover px-3.5 py-2.5 text-body text-popover-foreground shadow-2 outline-hidden",
        "focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background",
        "data-open:animate-in data-open:fade-in-0 data-open:slide-in-from-bottom-2 data-open:duration-220 data-open:ease-(--ease-out)",
        "data-closed:animate-out data-closed:fade-out-0 data-closed:duration-130 data-closed:ease-(--ease-in)",
        "data-[swipe=move]:translate-x-(--radix-toast-swipe-move-x) data-[swipe=cancel]:translate-x-0 data-[swipe=cancel]:transition-[translate] data-[swipe=end]:animate-out data-[swipe=end]:slide-out-to-right-full",
        className,
      )}
      {...props}
    />
  );
}

function ToastAction({ className, ...props }: React.ComponentProps<typeof ToastPrimitive.Action>) {
  return (
    <ToastPrimitive.Action
      data-slot="toast-action"
      className={cn(
        "relative ml-auto inline-flex h-7 shrink-0 items-center rounded-md px-2 text-control text-foreground outline-hidden transition-[background-color] duration-(--dur-1) before:absolute before:-inset-x-1 before:-inset-y-1.5 before:content-[''] hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring",
        className,
      )}
      {...props}
    />
  );
}

export { Toast, ToastAction, ToastProvider, ToastViewport };
