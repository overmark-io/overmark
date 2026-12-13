import { RadioGroup as RadioGroupPrimitive } from "radix-ui";
import type * as React from "react";
import { cn } from "#lib/utils";

// A choice card: a Radix RadioGroup item drawn as a tile with a title, a description and a 16 px
// radio dot at its trailing edge. Selected = the dot filled in ink, a 1 px ink ring and the
// `accent` fill; ink on panel/accent is ≥ 3 : 1 (theme.test NON_TEXT), so the state never rests
// on the fill alone (WCAG 1.4.11). The role stays `radio` in a `radiogroup`, keyboard
// included. Tiles sit in `ChoiceCards`, two or three a row, one per row on phones.

function ChoiceCards({
  className,
  ...props
}: React.ComponentProps<typeof RadioGroupPrimitive.Root>) {
  return (
    <RadioGroupPrimitive.Root
      data-slot="choice-cards"
      className={cn("grid gap-2 sm:auto-cols-fr sm:grid-flow-col", className)}
      {...props}
    />
  );
}

function ChoiceCard({
  className,
  title,
  description,
  ...props
}: Omit<React.ComponentProps<typeof RadioGroupPrimitive.Item>, "title"> & {
  title: React.ReactNode;
  description?: React.ReactNode;
}) {
  return (
    <RadioGroupPrimitive.Item
      data-slot="choice-card"
      className={cn(
        "group/choice-card grid min-h-11 grid-cols-[1fr_auto] items-start gap-x-3 gap-y-0.5 rounded-lg bg-background px-3.5 py-3 text-left shadow-1 outline-hidden transition-[background-color,box-shadow] duration-(--dur-1)",
        "hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50",
        "data-checked:bg-accent data-checked:shadow-[0_0_0_1px_var(--primary)]",
        className,
      )}
      {...props}
    >
      <span className="text-control text-foreground">{title}</span>
      <span
        aria-hidden="true"
        className="col-start-2 row-start-1 mt-0.5 size-4 rounded-full border border-input bg-background transition-[border-width,border-color] duration-(--dur-1) group-data-checked/choice-card:border-[5px] group-data-checked/choice-card:border-primary"
      />
      {description ? (
        <span className="col-start-1 text-meta text-muted-foreground">{description}</span>
      ) : null}
    </RadioGroupPrimitive.Item>
  );
}

export { ChoiceCard, ChoiceCards };
