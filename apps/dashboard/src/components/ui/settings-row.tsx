import type * as React from "react";
import { cn } from "#lib/utils";

// A settings row: label 13/500 and a 12 px muted description on the left, the control on the
// right (260 px for fields, auto for a switch or a button); at least 60 px tall with 16 px
// insets. Under 640 px label and description stack above a full-width control. `htmlFor` ties the
// label to the control, so clicking the words focuses it.

function SettingsRow({
  label,
  description,
  htmlFor,
  control = "field",
  className,
  children,
  ...props
}: Omit<React.ComponentProps<"div">, "children"> & {
  label: React.ReactNode;
  description?: React.ReactNode;
  htmlFor?: string;
  /** "field": a 260 px control column; "auto": as wide as the control (switch, button). */
  control?: "field" | "auto";
  children?: React.ReactNode;
}) {
  const Label = htmlFor ? "label" : "div";
  return (
    <div
      data-slot="settings-row"
      className={cn(
        "flex min-h-15 flex-col gap-3 px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-6",
        className,
      )}
      {...props}
    >
      <div className="flex min-w-0 flex-col gap-0.5">
        <Label htmlFor={htmlFor} className="text-control text-foreground">
          {label}
        </Label>
        {description ? <p className="text-meta text-muted-foreground">{description}</p> : null}
      </div>
      {children ? (
        <div
          data-slot="settings-row-control"
          className={cn(
            "flex min-w-0 items-center gap-2",
            control === "field" ? "w-full sm:w-[260px] sm:flex-none" : "sm:flex-none",
          )}
        >
          {children}
        </div>
      ) : null}
    </div>
  );
}

export { SettingsRow };
