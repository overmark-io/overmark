import { Tabs as TabsPrimitive } from "radix-ui";
import type * as React from "react";
import { cn } from "#lib/utils";

// Tabs as pills: 28 px ghost triggers, the active one on the `accent` fill in ink; a count after
// the label in faint tabular figures. 40 px hit area (44 px coarse) through `::before`. Weight
// never changes with state.

function Tabs({ className, ...props }: React.ComponentProps<typeof TabsPrimitive.Root>) {
  return (
    <TabsPrimitive.Root data-slot="tabs" className={cn("flex flex-col", className)} {...props} />
  );
}

function TabsList({ className, ...props }: React.ComponentProps<typeof TabsPrimitive.List>) {
  return (
    <TabsPrimitive.List
      data-slot="tabs-list"
      className={cn("flex min-w-0 items-center gap-0.5", className)}
      {...props}
    />
  );
}

function TabsTrigger({ className, ...props }: React.ComponentProps<typeof TabsPrimitive.Trigger>) {
  return (
    <TabsPrimitive.Trigger
      data-slot="tabs-trigger"
      className={cn(
        "relative inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-control whitespace-nowrap text-muted-foreground outline-hidden transition-[color,background-color] duration-(--dur-1)",
        "before:absolute before:inset-x-0 before:-inset-y-1.5 before:content-[''] coarse:before:-inset-y-2",
        "fine:hover:not-data-[state=active]:bg-muted fine:hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring",
        "data-[state=active]:bg-accent data-[state=active]:text-foreground disabled:pointer-events-none disabled:text-faint",
        className,
      )}
      {...props}
    />
  );
}

function TabsContent({ className, ...props }: React.ComponentProps<typeof TabsPrimitive.Content>) {
  return (
    <TabsPrimitive.Content
      data-slot="tabs-content"
      className={cn("outline-hidden", className)}
      {...props}
    />
  );
}

export { Tabs, TabsContent, TabsList, TabsTrigger };
