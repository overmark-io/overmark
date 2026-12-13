import { splitLinks } from "@overmark/shared/links";
import { splitBody } from "@overmark/shared/mentions";
import type { Person, PrincipalRef } from "@overmark/shared/types";
import { KeyRound } from "lucide-react";
import { PersonAvatar } from "#components/person-avatar";
import { Badge } from "#components/ui/badge";
import { cn } from "#lib/utils";
import { kindWord } from "./text";

// People's words (dashboard design §8): every value is a text node or a DOM property. A body is
// split into text, mention spans and checked links; names carry their Guest / API key marker.
// Bodies read at 14/22, at most 65 characters wide.

export function Body({
  body,
  mentions,
  className,
}: {
  body: string;
  mentions: readonly Person[];
  className?: string;
}) {
  return (
    <p
      data-slot="comment-body"
      className={cn(
        "m-0 max-w-[65ch] text-read [overflow-wrap:anywhere] whitespace-pre-wrap [unicode-bidi:isolate]",
        className,
      )}
      dir="auto"
    >
      {splitBody(body, mentions).map((seg, i) =>
        "mention" in seg ? (
          <span
            // biome-ignore lint/suspicious/noArrayIndexKey: segments of one immutable string
            key={i}
            data-slot="mention"
            className="rounded-sm bg-mention-bg px-0.5 font-medium text-mention"
          >
            @{seg.mention.name}
          </span>
        ) : (
          splitLinks(seg.text).map((part, j) =>
            "href" in part ? (
              <a
                // biome-ignore lint/suspicious/noArrayIndexKey: segments of one immutable string
                key={`${i}.${j}`}
                href={part.href}
                target="_blank"
                rel="noopener noreferrer nofollow ugc"
                className="text-brand underline decoration-[color-mix(in_oklch,currentColor_40%,transparent)] underline-offset-[3px] hover:decoration-current"
              >
                {part.text}
              </a>
            ) : (
              part.text
            ),
          )
        ),
      )}
    </p>
  );
}

/** A name, truncated with the full name in `title`, and its kind badge (§8). */
export function Name({
  who,
  className,
}: {
  who: Pick<PrincipalRef, "type" | "name">;
  className?: string;
}) {
  const kind = kindWord(who.type);
  return (
    <span className={cn("inline-flex min-w-0 items-center gap-1.5", className)}>
      <span className="name min-w-0" dir="auto" title={who.name}>
        {who.name}
      </span>
      {kind ? <Badge variant="outline">{kind}</Badge> : null}
    </span>
  );
}

/** Initials, or a key for an API key (§8). 24 px with 11 px initials (§8.4). */
export function PrincipalAvatar({
  who,
}: {
  who: Pick<PrincipalRef, "type" | "name"> & { id?: string };
}) {
  if (who.type === "api_key") {
    return (
      <span
        aria-hidden="true"
        className="inline-flex size-6 flex-none items-center justify-center rounded-full bg-accent text-muted-foreground"
      >
        <KeyRound size={14} strokeWidth={1.5} />
      </span>
    );
  }
  // Seeded by id like the sidebar's account row, so a person keeps one tint everywhere.
  return <PersonAvatar name={who.name} seed={who.id} size="sm" />;
}
