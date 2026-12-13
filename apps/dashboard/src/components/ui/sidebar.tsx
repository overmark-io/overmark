import { cva, type VariantProps } from "class-variance-authority";
import { PanelLeftIcon } from "lucide-react";
import { Slot } from "radix-ui";
import * as React from "react";
import { Button } from "#components/ui/button";
import { useIsMobile } from "#hooks/use-mobile";
import { isTyping } from "#lib/typing";
import { cn } from "#lib/utils";

// The app shell's sidebar: 256 px on the canvas with no fill of its own, the page one panel inset
// 8 px with radius 12 and a ring shadow; `offcanvas` collapse only (no icon mode, no rail, no
// sub-menus); breakpoint 1024 px; the state is not persisted; ⌘B / Ctrl+B only outside text
// fields; the phone drawer is a lazy chunk. Nav rows are 30 px drawn with a 40 px hit area (44 px
// on coarse pointers).

const SIDEBAR_WIDTH = "16rem";
const SIDEBAR_WIDTH_MOBILE = "18rem";
const SIDEBAR_KEYBOARD_SHORTCUT = "b";

const MobileSheet = React.lazy(() => import("./sidebar-sheet"));

type SidebarContextProps = {
  state: "expanded" | "collapsed";
  open: boolean;
  setOpen: (open: boolean) => void;
  openMobile: boolean;
  setOpenMobile: (open: boolean) => void;
  isMobile: boolean;
  toggleSidebar: () => void;
};

const SidebarContext = React.createContext<SidebarContextProps | null>(null);

function useSidebar() {
  const context = React.useContext(SidebarContext);
  if (!context) throw new Error("useSidebar must be used within a SidebarProvider.");
  return context;
}

function SidebarProvider({
  defaultOpen = true,
  open: openProp,
  onOpenChange: setOpenProp,
  className,
  style,
  children,
  ...props
}: React.ComponentProps<"div"> & {
  defaultOpen?: boolean;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  const isMobile = useIsMobile();
  const [openMobile, setOpenMobile] = React.useState(false);
  const [_open, _setOpen] = React.useState(defaultOpen);
  const open = openProp ?? _open;
  const setOpen = React.useCallback(
    (value: boolean | ((value: boolean) => boolean)) => {
      const next = typeof value === "function" ? value(open) : value;
      if (setOpenProp) setOpenProp(next);
      else _setOpen(next);
    },
    [setOpenProp, open],
  );

  const toggleSidebar = React.useCallback(() => {
    return isMobile ? setOpenMobile((o) => !o) : setOpen((o) => !o);
  }, [isMobile, setOpen]);

  React.useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.key === SIDEBAR_KEYBOARD_SHORTCUT &&
        (event.metaKey || event.ctrlKey) &&
        !event.altKey &&
        !event.shiftKey &&
        !isTyping(document.activeElement)
      ) {
        event.preventDefault();
        toggleSidebar();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [toggleSidebar]);

  const state = open ? "expanded" : "collapsed";
  const value = React.useMemo<SidebarContextProps>(
    () => ({ state, open, setOpen, isMobile, openMobile, setOpenMobile, toggleSidebar }),
    [state, open, setOpen, isMobile, openMobile, toggleSidebar],
  );

  return (
    <SidebarContext.Provider value={value}>
      <div
        data-slot="sidebar-wrapper"
        data-state={state}
        style={{ "--sidebar-width": SIDEBAR_WIDTH, ...style } as React.CSSProperties}
        className={cn("group/sidebar-wrapper flex min-h-svh w-full bg-sidebar", className)}
        {...props}
      >
        {children}
      </div>
    </SidebarContext.Provider>
  );
}

/**
 * From 1024 px a fixed 256 px column on the canvas (`<aside>`); below it the same children in a
 * modal drawer from the left, named "Navigation", whose close button takes focus.
 */
function Sidebar({ className, children, ...props }: React.ComponentProps<"aside">) {
  const { isMobile, state, openMobile, setOpenMobile } = useSidebar();
  const [sheetUsed, setSheetUsed] = React.useState(false);
  if (isMobile && openMobile && !sheetUsed) setSheetUsed(true);

  if (isMobile) {
    return sheetUsed ? (
      <React.Suspense fallback={null}>
        <MobileSheet
          open={openMobile}
          onOpenChange={setOpenMobile}
          width={SIDEBAR_WIDTH_MOBILE}
          className={className}
        >
          {children}
        </MobileSheet>
      </React.Suspense>
    ) : null;
  }

  return (
    <div
      className="group peer hidden text-sidebar-foreground lg:block"
      data-state={state}
      data-collapsible={state === "collapsed" ? "offcanvas" : ""}
      data-slot="sidebar"
    >
      <div
        data-slot="sidebar-gap"
        className="relative w-(--sidebar-width) bg-transparent transition-[width] duration-(--dur-3) ease-(--ease-out) group-data-[collapsible=offcanvas]:w-0"
      />
      <aside
        data-slot="sidebar-container"
        inert={state === "collapsed" || undefined}
        className={cn(
          "fixed inset-y-0 left-0 z-(--z-sticky) hidden h-svh w-(--sidebar-width) transition-[translate] duration-(--dur-3) ease-(--ease-out) group-data-[collapsible=offcanvas]:-translate-x-full lg:flex",
          className,
        )}
        {...props}
      >
        <div
          data-sidebar="sidebar"
          data-slot="sidebar-inner"
          className="flex size-full flex-col bg-sidebar"
        >
          {children}
        </div>
      </aside>
    </div>
  );
}

function SidebarTrigger({ className, onClick, ...props }: React.ComponentProps<typeof Button>) {
  const { toggleSidebar } = useSidebar();
  return (
    <Button
      data-sidebar="trigger"
      data-slot="sidebar-trigger"
      variant="ghost"
      size="icon-sm"
      className={className}
      onClick={(event) => {
        onClick?.(event);
        toggleSidebar();
      }}
      {...props}
    >
      <PanelLeftIcon strokeWidth={1.5} />
    </Button>
  );
}

/**
 * The panel on the canvas: from 1024 px inset 8 px with radius 12 and the ring shadow; below it
 * full bleed and flat.
 */
function SidebarInset({ className, ...props }: React.ComponentProps<"main">) {
  return (
    <main
      data-slot="sidebar-inset"
      className={cn(
        "relative flex w-full min-w-0 flex-1 flex-col bg-background lg:m-2 lg:ml-0 lg:w-auto lg:rounded-xl lg:shadow-1 lg:group-data-[state=collapsed]/sidebar-wrapper:ml-2",
        className,
      )}
      {...props}
    />
  );
}

function SidebarHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="sidebar-header"
      data-sidebar="header"
      className={cn("flex flex-col gap-1 p-2 pb-1", className)}
      {...props}
    />
  );
}

function SidebarFooter({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="sidebar-footer"
      data-sidebar="footer"
      className={cn("flex flex-col gap-0.5 p-2 pt-1 coarse:gap-0", className)}
      {...props}
    />
  );
}

function SidebarSeparator({ className, ...props }: React.ComponentProps<"hr">) {
  return (
    <hr
      data-slot="sidebar-separator"
      data-sidebar="separator"
      className={cn("mx-3 my-1 h-px border-0 bg-sidebar-border", className)}
      {...props}
    />
  );
}

function SidebarContent({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="sidebar-content"
      data-sidebar="content"
      className={cn("relative flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto py-1", className)}
      {...props}
    />
  );
}

function SidebarGroup({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="sidebar-group"
      data-sidebar="group"
      className={cn("relative flex w-full min-w-0 flex-col px-2", className)}
      {...props}
    />
  );
}

function SidebarGroupLabel({
  className,
  asChild = false,
  ...props
}: React.ComponentProps<"div"> & { asChild?: boolean }) {
  const Comp = asChild ? Slot.Root : "div";
  return (
    <Comp
      data-slot="sidebar-group-label"
      data-sidebar="group-label"
      className={cn(
        "flex h-7 min-w-0 shrink-0 items-center px-2 text-meta text-muted-foreground has-[+[data-slot=sidebar-group-action]]:coarse:h-11",
        className,
      )}
      {...props}
    />
  );
}

/** 24 px drawn, extended to 40 px (44 px on coarse pointers). */
function SidebarGroupAction({
  className,
  asChild = false,
  ...props
}: React.ComponentProps<"button"> & { asChild?: boolean }) {
  const Comp = asChild ? Slot.Root : "button";
  return (
    <Comp
      data-slot="sidebar-group-action"
      data-sidebar="group-action"
      className={cn(
        "absolute top-0.5 right-2 flex size-6 items-center justify-center rounded-sm text-faint outline-hidden transition-[color,background-color] duration-(--dur-1) before:absolute before:-inset-2 before:content-[''] hover:bg-sidebar-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring coarse:top-0 coarse:size-11 coarse:before:inset-0 [&>svg]:size-4 [&>svg]:shrink-0",
        className,
      )}
      {...props}
    />
  );
}

function SidebarGroupContent({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="sidebar-group-content"
      data-sidebar="group-content"
      className={cn("w-full", className)}
      {...props}
    />
  );
}

function SidebarMenu({ className, ...props }: React.ComponentProps<"ul">) {
  return (
    <ul
      data-slot="sidebar-menu"
      data-sidebar="menu"
      className={cn("flex w-full min-w-0 flex-col gap-px coarse:gap-0", className)}
      {...props}
    />
  );
}

function SidebarMenuItem({ className, ...props }: React.ComponentProps<"li">) {
  return (
    <li
      data-slot="sidebar-menu-item"
      data-sidebar="menu-item"
      className={cn("group/menu-item relative", className)}
      {...props}
    />
  );
}

const sidebarMenuButtonVariants = cva(
  [
    "peer/menu-button relative flex w-full min-w-0 items-center gap-2 rounded-md px-2 text-left text-body text-sidebar-foreground outline-hidden",
    "transition-[background-color,color] duration-(--dur-1) ease-(--ease-out) before:absolute before:inset-x-0 before:content-[''] coarse:before:inset-y-0",
    "hover:bg-sidebar-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
    "aria-[current=page]:bg-sidebar-accent aria-[current=page]:font-medium data-active:bg-sidebar-accent aria-expanded:bg-sidebar-accent",
    "disabled:pointer-events-none disabled:opacity-50",
    "[&>svg]:size-4 [&>svg]:shrink-0 [&>svg]:text-faint aria-[current=page]:[&>svg]:text-foreground",
  ],
  {
    variants: {
      size: {
        default: "h-[30px] before:-inset-y-[5px] coarse:h-11",
        lg: "h-8 before:-inset-y-1 coarse:h-11",
      },
    },
    defaultVariants: { size: "default" },
  },
);

function SidebarMenuButton({
  asChild = false,
  isActive = false,
  size = "default",
  className,
  ...props
}: React.ComponentProps<"button"> & {
  asChild?: boolean;
  isActive?: boolean;
} & VariantProps<typeof sidebarMenuButtonVariants>) {
  const Comp = asChild ? Slot.Root : "button";
  return (
    <Comp
      data-slot="sidebar-menu-button"
      data-sidebar="menu-button"
      data-size={size}
      data-active={isActive || undefined}
      className={cn(sidebarMenuButtonVariants({ size }), className)}
      {...props}
    />
  );
}

/** A count at the end of a menu button, muted and tabular: decorative, the name says it. */
function SidebarMenuBadge({ className, ...props }: React.ComponentProps<"span">) {
  return (
    <span
      data-slot="sidebar-menu-badge"
      data-sidebar="menu-badge"
      aria-hidden="true"
      className={cn(
        "pointer-events-none absolute top-1/2 right-2 flex h-5 min-w-5 -translate-y-1/2 items-center justify-end text-meta text-muted-foreground tabular-nums select-none",
        className,
      )}
      {...props}
    />
  );
}

export {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupAction,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarInset,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
  SidebarSeparator,
  SidebarTrigger,
  useSidebar,
};
