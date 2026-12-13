import type { ReactNode } from "react";
import { SidebarTrigger, useSidebar } from "#components/ui/sidebar";
import { cn } from "#lib/utils";

// The panel bar: 48 px at the top of the panel with a bottom hairline, holding the title
// (13/500), pill tabs and the screen's actions. Below 1024 px the tabs move to a second 40 px row
// that scrolls sideways (no fade over the scroll). While ⌘B has hidden the sidebar, the bar
// starts with the button that shows it again (the shell's own row then hides).

export function PanelBar({
  title,
  tabs,
  actions,
  className,
}: {
  title: ReactNode;
  tabs?: ReactNode;
  actions?: ReactNode;
  className?: string;
}) {
  const { isMobile, state } = useSidebar();
  return (
    <div
      data-panel-bar=""
      className={cn(
        "flex flex-none flex-col border-b border-border lg:min-h-12 lg:flex-row lg:items-center lg:gap-3 lg:px-3",
        className,
      )}
    >
      <div className="flex h-10 min-w-0 items-center gap-2 px-4 sm:px-6 lg:h-12 lg:flex-none lg:px-1">
        {!isMobile && state === "collapsed" ? <SidebarTrigger aria-label="Show sidebar" /> : null}
        <div className="name min-w-0 text-control text-foreground lg:max-w-[16rem]" dir="auto">
          {title}
        </div>
      </div>
      {tabs ? (
        <div className="no-scrollbar flex h-10 min-w-0 items-center overflow-x-auto px-3 sm:px-5 lg:h-12 lg:flex-1 lg:px-0">
          {tabs}
        </div>
      ) : (
        <div className="hidden lg:block lg:flex-1" />
      )}
      {actions ? (
        <div className="flex flex-none items-center gap-2 px-4 pb-2 sm:px-6 lg:p-0">{actions}</div>
      ) : null}
    </div>
  );
}
