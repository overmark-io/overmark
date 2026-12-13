import { type ComponentProps, type ReactNode, useId } from "react";
import { Card, CardRows } from "#components/ui/card";
import { SettingsRow } from "#components/ui/settings-row";
import { Skeleton } from "#components/ui/skeleton";
import { Switch } from "#components/ui/switch";
import { cn } from "#lib/utils";
import { Button } from "./button";
import { FieldMessage } from "./field-message";

// Settings rows built on SettingsRow: a field row (label and description left, a 260 px control
// right, the error under the control), a switch row (the switch at the right on every width; the
// whole label toggles it), the danger zone, and a skeleton of rows the exact height of real ones.
// Labels are `<label for>`, never aria-labelledby.

/** A row with a text field, select or similar: `children` gets the control's id and describedby. */
export function FieldRow({
  label,
  description,
  error,
  id,
  className,
  children,
}: {
  label: ReactNode;
  description?: ReactNode;
  error?: string | null;
  id?: string;
  className?: string;
  children: (control: { id: string; describedBy: string | undefined }) => ReactNode;
}) {
  const auto = useId();
  const controlId = id ?? auto;
  const descriptionId = description ? `${controlId}-d` : undefined;
  const errorId = error ? `${controlId}-e` : undefined;
  return (
    <SettingsRow
      htmlFor={controlId}
      label={label}
      description={description ? <span id={descriptionId}>{description}</span> : undefined}
      className={cn(error && "sm:items-start", className)}
    >
      <div className="flex w-full min-w-0 flex-col gap-1.5">
        {children({
          id: controlId,
          describedBy: [errorId, descriptionId].filter(Boolean).join(" ") || undefined,
        })}
        {error ? <FieldMessage id={errorId}>{error}</FieldMessage> : null}
      </div>
    </SettingsRow>
  );
}

/** A switch row: label and description left, the switch right on every width. */
export function SwitchRow({
  label,
  description,
  id,
  className,
  ...props
}: ComponentProps<typeof Switch> & { label: ReactNode; description?: ReactNode }) {
  const auto = useId();
  const switchId = id ?? auto;
  const descriptionId = description ? `${switchId}-d` : undefined;
  return (
    <SettingsRow
      htmlFor={switchId}
      control="auto"
      label={label}
      description={description ? <span id={descriptionId}>{description}</span> : undefined}
      className={cn(
        "flex-row items-center justify-between gap-4 has-disabled:[&_label]:text-muted-foreground",
        className,
      )}
    >
      <Switch id={switchId} aria-describedby={descriptionId} {...props} />
    </SettingsRow>
  );
}

/** The danger zone: its own heading and card, apart from the rest. */
export function DangerZone({ children }: { children: ReactNode }) {
  return (
    <section aria-label="Danger zone" className="flex flex-col gap-3">
      <h2 className="text-heading">Danger zone</h2>
      <Card>
        <CardRows>{children}</CardRows>
      </Card>
    </section>
  );
}

/** One destructive action in the danger zone; its title is a heading (h3). */
export function DangerRow({
  title,
  description,
  action,
}: {
  title: string;
  description: ReactNode;
  action: ReactNode;
}) {
  return (
    <SettingsRow
      control="auto"
      label={<h3 className="text-control">{title}</h3>}
      description={description}
    >
      {action}
    </SettingsRow>
  );
}

/**
 * Settings rows while loading, each as tall as a loaded one. Given the rows' labels (static text,
 * known before the data), the real label and description show and only the control is a
 * skeleton, so a description that wraps on a phone wraps the same way in both states. Given a
 * count, the label and description are bars too. Controls: a 32 px field (44 px on coarse
 * pointers), a switch or a button.
 */
export function RowsSkeleton({
  rows,
  control = "field",
  className,
}: {
  rows: number | { label: ReactNode; description?: ReactNode }[];
  control?: "field" | "switch" | "button" | "none";
  className?: string;
}) {
  const list = typeof rows === "number" ? Array.from({ length: rows }, () => null) : rows;
  const block =
    control === "field" ? (
      <Skeleton className="h-8 w-full coarse:h-11" />
    ) : control === "switch" ? (
      <Skeleton className="h-[18px] w-[30px] rounded-full" />
    ) : control === "button" ? (
      <Skeleton className="h-8 w-24" />
    ) : null;
  return (
    <Card aria-busy="true" className={className}>
      <span className="sr-only">Loading</span>
      <CardRows>
        {list.map((row, i) => (
          <SettingsRow
            // biome-ignore lint/suspicious/noArrayIndexKey: a fixed list of placeholders.
            key={i}
            control={control === "field" ? "field" : "auto"}
            className={cn(control === "switch" && "flex-row items-center justify-between gap-4")}
            label={row ? row.label : <Bar className="my-px h-4 w-28" />}
            description={row ? row.description : <Bar className="my-px h-3.5 w-52 max-w-full" />}
          >
            {block}
          </SettingsRow>
        ))}
      </CardRows>
    </Card>
  );
}

/** A skeleton bar that may sit inside a `<p>` (the row's description). */
export function Bar({ className }: { className: string }) {
  return (
    <span aria-hidden="true" className={cn("skeleton block rounded-sm bg-accent", className)} />
  );
}

/**
 * The foot of a form card: Save and Cancel, right-aligned over a hairline, only while the form
 * differs from what is saved (restyle S13); nothing at all at rest.
 */
export function DirtyFooter({
  dirty,
  pending,
  onCancel,
  label = "Save changes",
}: {
  dirty: boolean;
  pending: boolean;
  onCancel: () => void;
  label?: string;
}) {
  if (!dirty && !pending) return null;
  return (
    <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border px-4 py-3">
      <Button variant="ghost" onClick={onCancel} disabled={pending}>
        Cancel
      </Button>
      <Button type="submit" pending={pending}>
        {label}
      </Button>
    </div>
  );
}
