import { ChevronRight } from "lucide-react";
import type { ReactNode } from "react";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "#components/ui/collapsible";
import { cn } from "#lib/utils";

// A disclosure (restyle design §6.3, visual review B1): a ghost trigger with a drawn 16 px
// chevron that turns 90° when open, the same on every pointer, 40 px hit area (44 px coarse).
// Closed by default; the open state is not kept anywhere.

export function Disclosure({
  label,
  children,
  className,
  contentClassName,
  defaultOpen,
}: {
  label: ReactNode;
  children: ReactNode;
  className?: string;
  contentClassName?: string;
  defaultOpen?: boolean;
}) {
  return (
    <Collapsible defaultOpen={defaultOpen} className={cn("flex min-w-0 flex-col", className)}>
      <CollapsibleTrigger className="group/disclosure relative -mx-2 inline-flex h-8 w-fit max-w-[calc(100%+1rem)] items-center gap-1.5 rounded-md px-2 text-control text-muted-foreground outline-hidden transition-[color,background-color] duration-(--dur-1) before:absolute before:-inset-y-1 before:inset-x-0 before:content-[''] hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring coarse:h-11 coarse:before:inset-y-0 data-[state=open]:text-foreground">
        <ChevronRight
          size={16}
          strokeWidth={1.5}
          aria-hidden="true"
          className="flex-none text-faint transition-transform duration-(--dur-2) ease-(--ease-out) group-data-[state=open]/disclosure:rotate-90"
        />
        <span className="min-w-0 truncate">{label}</span>
      </CollapsibleTrigger>
      <CollapsibleContent className={cn("min-w-0 pt-2", contentClassName)}>
        {children}
      </CollapsibleContent>
    </Collapsible>
  );
}
