import { type ComponentProps, type ReactNode, useId } from "react";
import { Checkbox } from "#components/ui/checkbox";
import { Field, FieldContent, FieldDescription, FieldLabel } from "#components/ui/field";
import { cn } from "#lib/utils";

// A checkbox with its label (restyle design §6.3, §6.4): the whole row is the label and the hit
// area, at least 40 px tall (44 px on coarse pointers). `className` is the row's. `children`
// replaces the visible label (e.g. to add a link) and must read the same as `label`.

export function CheckboxField({
  label,
  description,
  id,
  className,
  children,
  ...props
}: ComponentProps<typeof Checkbox> & {
  label: string;
  description?: ReactNode;
  children?: ReactNode;
}) {
  const auto = useId();
  const boxId = id ?? auto;
  const descriptionId = description ? `${boxId}-description` : undefined;
  return (
    <Field
      orientation="horizontal"
      className={cn("min-h-10 items-start gap-0 coarse:min-h-11", className)}
    >
      <FieldLabel
        htmlFor={boxId}
        className="flex min-h-10 w-full cursor-pointer items-start gap-2.5 py-[11px] text-body font-normal coarse:min-h-11 coarse:py-[13px]"
      >
        <Checkbox
          id={boxId}
          aria-label={label}
          aria-describedby={descriptionId}
          className="mt-0.5"
          {...props}
        />
        <FieldContent>
          <span id={`${boxId}-l`}>{children ?? label}</span>
          {description ? (
            <FieldDescription id={descriptionId}>{description}</FieldDescription>
          ) : null}
        </FieldContent>
      </FieldLabel>
    </Field>
  );
}
