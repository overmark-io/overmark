import { type ComponentProps, type ReactNode, useId } from "react";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "#components/ui/field";
import { NativeSelect } from "#components/ui/native-select";
import { RadioGroup, RadioGroupItem } from "#components/ui/radio-group";
import { cn } from "#lib/utils";
import { FieldMessage } from "./field-message";

// The choice fields (restyle design §6.3, §6.4): a native select with its label and a radio group
// from an options array (options are data). The switch row is `switch-field.tsx`. Every row is its own label and at
// least 40 px tall (44 px on coarse pointers); descriptions and errors are tied with
// `aria-describedby`; rest props reach the control (code review S9).

export function SelectField({
  label,
  description,
  error,
  className,
  id,
  children,
  ...props
}: Omit<ComponentProps<typeof NativeSelect>, "className"> & {
  label: string;
  description?: ReactNode;
  error?: string | null;
  className?: string;
}) {
  const auto = useId();
  const selectId = id ?? auto;
  const showDescription = Boolean(description) && !error;
  const describedBy =
    [error ? `${selectId}-error` : null, showDescription ? `${selectId}-description` : null]
      .filter(Boolean)
      .join(" ") || undefined;
  return (
    <Field data-invalid={error ? true : undefined} className={className}>
      <FieldLabel htmlFor={selectId}>{label}</FieldLabel>
      <NativeSelect
        id={selectId}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy}
        {...props}
      >
        {children}
      </NativeSelect>
      {error ? <FieldMessage id={`${selectId}-error`}>{error}</FieldMessage> : null}
      {showDescription ? (
        <FieldDescription id={`${selectId}-description`}>{description}</FieldDescription>
      ) : null}
    </Field>
  );
}

export interface RadioOption<T extends string> {
  value: T;
  label: ReactNode;
  description?: ReactNode;
  disabled?: boolean;
}

export function RadioField<T extends string>({
  legend,
  hideLegend,
  value,
  options,
  onValueChange,
  description,
  className,
  ...props
}: Omit<ComponentProps<typeof RadioGroup>, "value" | "onValueChange" | "defaultValue"> & {
  legend: string;
  /** The legend stays for screen readers when a section heading already says it. */
  hideLegend?: boolean;
  value: T | null;
  options: RadioOption<T>[];
  onValueChange: (value: T) => void;
  description?: ReactNode;
}) {
  const id = useId();
  return (
    <FieldSet
      className={cn("gap-0", className)}
      aria-describedby={description ? `${id}-d` : undefined}
    >
      <FieldLegend variant="label" className={hideLegend ? "sr-only" : "mb-1"}>
        {legend}
      </FieldLegend>
      <RadioGroup
        value={value ?? ""}
        onValueChange={(v) => onValueChange(v as T)}
        className="gap-0"
        {...props}
      >
        {options.map((o) => {
          const itemId = `${id}-${o.value}`;
          return (
            <FieldLabel
              key={o.value}
              htmlFor={itemId}
              className="group/choice flex min-h-10 w-full cursor-pointer items-start gap-2.5 py-[11px] text-body font-normal has-disabled:cursor-not-allowed coarse:min-h-11 coarse:py-[13px]"
            >
              <RadioGroupItem
                id={itemId}
                value={o.value}
                disabled={o.disabled}
                aria-labelledby={`${itemId}-l`}
                aria-describedby={o.description ? `${itemId}-d` : undefined}
                className="mt-0.5"
              />
              <FieldContent className="min-w-0">
                <span id={`${itemId}-l`} className="group-has-disabled/choice:opacity-50">
                  {o.label}
                </span>
                {o.description ? (
                  <FieldDescription id={`${itemId}-d`}>{o.description}</FieldDescription>
                ) : null}
              </FieldContent>
            </FieldLabel>
          );
        })}
      </RadioGroup>
      {description ? (
        <FieldDescription id={`${id}-d`} className="mt-1">
          {description}
        </FieldDescription>
      ) : null}
    </FieldSet>
  );
}
