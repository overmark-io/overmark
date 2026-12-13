import { initials } from "@overmark/shared/initials";
import type { ReactNode } from "react";
import { Avatar, AvatarFallback } from "#components/ui/avatar";
import { Badge } from "#components/ui/badge";
import { cn } from "#lib/utils";

// Initials on a soft tint; never a remote image. Sizes xs 20, sm 24, md 32; initials 11 px at
// least, the same letters as the widget's (`@overmark/shared/initials`). The tint is one of six,
// hashed from `seed` (an id where the caller has one, else the name), so a person keeps their
// colour everywhere. Organizations and projects are rounded squares.

const SIZES = { xs: "size-5", sm: "size-6", md: "size-8" } as const;

const TINTS = [
  "bg-avatar-1 text-avatar-fg-1",
  "bg-avatar-2 text-avatar-fg-2",
  "bg-avatar-3 text-avatar-fg-3",
  "bg-avatar-4 text-avatar-fg-4",
  "bg-avatar-5 text-avatar-fg-5",
  "bg-avatar-6 text-avatar-fg-6",
] as const;

/** One of the six tints for a string (FNV-1a). */
export function tintFor(seed: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < seed.length; i++) h = Math.imul(h ^ seed.charCodeAt(i), 0x01000193);
  return TINTS[(h >>> 0) % TINTS.length] as string;
}

export function PersonAvatar({
  name,
  seed,
  size = "sm",
  className,
}: {
  name: string;
  seed?: string;
  size?: keyof typeof SIZES;
  className?: string;
}) {
  return (
    <Avatar aria-hidden="true" className={cn(SIZES[size], className)}>
      <AvatarFallback className={cn(tintFor(seed ?? name), size === "md" && "text-[12px]")}>
        {initials(name)}
      </AvatarFallback>
    </Avatar>
  );
}

/** A rounded-square tile with an organization's or project's initial. */
export function Monogram({
  name,
  seed,
  className,
}: {
  name: string;
  seed?: string;
  className?: string;
}) {
  const first = Array.from(name.trim())[0]?.toUpperCase() ?? "?";
  return (
    <span
      aria-hidden="true"
      className={cn(
        "inline-flex size-5 flex-none items-center justify-center rounded-sm text-[11px] leading-none font-semibold",
        tintFor(seed ?? name),
        className,
      )}
    >
      {first}
    </span>
  );
}

/**
 * A person in a table row: a 24 px avatar, the name at 13/500 with a
 * "You" badge, and the email in 12 px muted under it. Both lines truncate.
 */
export function PersonBlock({
  name,
  seed,
  email,
  you,
  badge,
}: {
  name: string;
  seed?: string;
  email?: string | null;
  you?: boolean;
  badge?: ReactNode;
}) {
  return (
    <span className="flex min-w-0 items-center gap-2.5">
      <PersonAvatar name={name} seed={seed} />
      <span className="flex min-w-0 flex-col">
        <span className="flex min-w-0 items-center gap-1.5">
          <span className="name min-w-0 text-control" dir="auto" title={name}>
            {name}
          </span>
          {you ? <Badge variant="brand">You</Badge> : null}
          {badge}
        </span>
        {email ? (
          <span className="name text-meta font-normal text-muted-foreground" title={email}>
            {email}
          </span>
        ) : null}
      </span>
    </span>
  );
}
