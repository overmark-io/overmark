import { type ComponentProps, type ReactNode, useId } from "react";
import { Field, FieldContent, FieldDescription, FieldLabel } from "#components/ui/field";
import { Switch } from "#components/ui/switch";
import { cn } from "#lib/utils";

// A switch with its label (restyle design §6.3, §6.4): the whole row is the label, at least
// 40 px tall (44 px on coarse pointers); `role="switch"` and `aria-checked` come from Radix. Its
// own module so the inbox's first paint does not carry the select and radio code.

export function SwitchField({
  label,
  description,
  id,
  className,
  ...props
}: ComponentProps<typeof Switch> & { label: ReactNode; description?: ReactNode }) {
  const auto = useId();
  const switchId = id ?? auto;
  return (
    <Field orientation="horizontal" className={cn("gap-0", className)}>
      <FieldLabel
        htmlFor={switchId}
        className="flex min-h-10 w-full cursor-pointer items-start gap-3 py-[11px] text-body font-normal coarse:min-h-11 coarse:py-[13px]"
      >
        <Switch
          id={switchId}
          aria-labelledby={`${switchId}-l`}
          aria-describedby={description ? `${switchId}-d` : undefined}
          className="mt-px"
          {...props}
        />
        <FieldContent className="min-w-0">
          <span id={`${switchId}-l`}>{label}</span>
          {description ? (
            <FieldDescription id={`${switchId}-d`}>{description}</FieldDescription>
          ) : null}
        </FieldContent>
      </FieldLabel>
    </Field>
  );
}
