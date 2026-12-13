import { Link } from "@tanstack/react-router";
import { type ReactNode, useId } from "react";
import { cn } from "#lib/utils";
import { Button } from "./button";

// The page header and body: the title (the h1 the announcer focuses, 22/28) with an optional line
// under it and actions on the right, in a column centred in the panel: 720 px for forms, 880 px
// for tables, 40 px from the top. `titleHidden` keeps the h1 for screen readers where the panel
// bar already names the screen (project tabs).

export function PageHeader({
  title,
  description,
  actions,
  tabs,
  titleHidden,
}: {
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  tabs?: ReactNode;
  titleHidden?: boolean;
}) {
  // A hidden title with nothing beside it takes no room (absolutely placed, no flex gap).
  if (titleHidden && !actions && !tabs) {
    return (
      <h1 tabIndex={-1} className="sr-only">
        {title}
      </h1>
    );
  }
  return (
    <div className="flex flex-col gap-3">
      <div
        className={cn("flex flex-wrap items-end justify-between gap-3", titleHidden && "contents")}
      >
        <div className={cn("flex min-w-0 flex-col gap-1", titleHidden && "contents")}>
          <h1 tabIndex={-1} className={titleHidden ? "sr-only" : "min-w-0 text-title"}>
            {title}
          </h1>
          {description ? <p className="text-body text-muted-foreground">{description}</p> : null}
        </div>
        {actions ? <div className="flex flex-wrap gap-2">{actions}</div> : null}
      </div>
      {tabs}
    </div>
  );
}

export function PageBody({
  width = "form",
  children,
  className,
}: {
  width?: "form" | "table";
  children: ReactNode;
  className?: string;
}) {
  return (
    <div
      data-page-body={width}
      className={cn(
        "flex w-full flex-col gap-10",
        width === "form" ? "max-w-[720px]" : "max-w-[880px]",
        className,
      )}
    >
      {children}
    </div>
  );
}

/**
 * The padded frame of a settings-like screen inside the panel: a centred column as wide as its
 * body (720 px for a form, 880 px for tables).
 */
export function PageFrame({ children }: { children: ReactNode }) {
  return (
    <div className="px-4 py-6 sm:px-6 lg:px-8 lg:pt-10 lg:pb-12">
      <div className="mx-auto flex w-full max-w-[880px] flex-col gap-8 has-[>[data-page-body=form]]:max-w-[720px]">
        {children}
      </div>
    </div>
  );
}

export interface NavTab {
  to: string;
  params?: Record<string, string>;
  label: string;
  current: boolean;
}

/**
 * Pill tabs that are navigation, not Radix Tabs: links with
 * `aria-current="page"`, 28 px ghost pills, the current one on the `accent` fill; the hit area
 * is 40 px (44 px coarse) through `::before`.
 */
export function NavTabs({
  label,
  items,
  className,
}: {
  label: string;
  items: NavTab[];
  className?: string;
}) {
  return (
    <nav aria-label={label} className={cn("flex items-center gap-0.5", className)}>
      {items.map((t) => (
        <Link
          key={t.label}
          to={t.to}
          params={t.params}
          activeOptions={{ exact: true, includeSearch: false }}
          activeProps={{ "aria-current": t.current ? "page" : undefined }}
          inactiveProps={{ "aria-current": t.current ? "page" : undefined }}
          className="relative inline-flex h-7 flex-none items-center rounded-md px-2.5 text-control whitespace-nowrap text-muted-foreground outline-hidden transition-[color,background-color] duration-(--dur-1) before:absolute before:inset-x-0 before:-inset-y-1.5 before:content-[''] fine:hover:not-aria-[current=page]:bg-muted fine:hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring aria-[current=page]:bg-accent aria-[current=page]:text-foreground coarse:before:-inset-y-2"
        >
          {t.label}
        </Link>
      ))}
    </nav>
  );
}

/**
 * Save and Cancel at a form section's foot, only while it differs from what is saved (S13): a
 * section at rest shows no dead buttons.
 */
export function DirtyActions({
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
    <div className="flex flex-wrap justify-end gap-2">
      <Button type="submit" pending={pending}>
        {label}
      </Button>
      <Button variant="ghost" onClick={onCancel} disabled={pending}>
        Cancel
      </Button>
    </div>
  );
}

/**
 * A settings section: a 14/500 heading with one muted line, an action at the
 * right of the heading, then its content, usually a card of rows. The section is a region named
 * by `aria-label` (never aria-labelledby: Firefox 159 under Playwright, project memory).
 */
export function SettingsSection({
  title,
  description,
  children,
  id,
  aside,
  tone,
  className,
  step,
}: {
  title?: string;
  /**
   * A numbered step (Install): a 24 px number tile before the title.
   * The heading and region still read "1. Allowed domains".
   */
  step?: number;
  description?: ReactNode;
  children: ReactNode;
  id?: string;
  aside?: ReactNode;
  /** The danger zone: the title in the destructive colour. */
  tone?: "danger";
  className?: string;
}) {
  const auto = useId();
  const headingId = id ?? auto;
  return (
    <section
      aria-label={step && title ? `${step}. ${title}` : title}
      className={cn("flex min-w-0 flex-col gap-3", className)}
    >
      {title || aside || description ? (
        <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-3">
          <div className="flex min-w-0 flex-col gap-0.5">
            {title ? (
              <h2
                id={headingId}
                className={cn(
                  "text-heading",
                  step && "flex items-center gap-2.5",
                  tone === "danger" && "text-destructive",
                )}
              >
                {step ? (
                  <>
                    <span
                      aria-hidden="true"
                      className="flex size-6 flex-none items-center justify-center rounded-sm bg-muted text-meta font-medium text-muted-foreground tabular-nums"
                    >
                      {step}
                    </span>
                    <span aria-hidden="true">{title}</span>
                    <span className="sr-only">{`${step}. ${title}`}</span>
                  </>
                ) : (
                  title
                )}
              </h2>
            ) : null}
            {description ? (
              <p className="max-w-[65ch] text-body text-muted-foreground">{description}</p>
            ) : null}
          </div>
          {aside}
        </div>
      ) : null}
      {children}
    </section>
  );
}
