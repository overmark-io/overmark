import { type ComponentProps, type ReactNode, useId } from "react";
import { Field, FieldDescription, FieldLabel } from "#components/ui/field";
import { Input } from "#components/ui/input";
import { cn } from "#lib/utils";
import { FieldMessage } from "./field-message";

// One labelled text field (restyle design §6.3, replaces FieldShell/Field): the label focuses
// the input, the description and the error are tied to it with `aria-describedby`, an error sets
// `aria-invalid`, and the description hides while an error shows (D20, review L11).

export interface TextFieldProps extends Omit<ComponentProps<typeof Input>, "size"> {
  label: string;
  description?: ReactNode;
  error?: string | null;
  /** A link or control at the right of the label row ("Forgot password?"). */
  aside?: ReactNode;
  /** Classes on the input itself (`className` is the field's). */
  inputClassName?: string;
}

export function TextField({
  label,
  description,
  error,
  aside,
  id,
  className,
  inputClassName,
  ...props
}: TextFieldProps) {
  const auto = useId();
  const inputId = id ?? auto;
  const showDescription = Boolean(description) && !error;
  const descriptionId = showDescription ? `${inputId}-description` : undefined;
  const errorId = error ? `${inputId}-error` : undefined;
  return (
    <Field data-invalid={error ? true : undefined} className={className}>
      <div className="flex min-h-[18px] items-baseline justify-between gap-3">
        <FieldLabel htmlFor={inputId}>{label}</FieldLabel>
        {aside}
      </div>
      <Input
        id={inputId}
        aria-invalid={error ? true : undefined}
        aria-describedby={[errorId, descriptionId].filter(Boolean).join(" ") || undefined}
        className={cn(inputClassName)}
        {...props}
      />
      {error ? <FieldMessage id={errorId}>{error}</FieldMessage> : null}
      {showDescription ? (
        <FieldDescription id={descriptionId}>{description}</FieldDescription>
      ) : null}
    </Field>
  );
}
