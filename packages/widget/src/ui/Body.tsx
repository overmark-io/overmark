import type { Person, PrincipalRef } from "@overmark/shared";
import { initials } from "@overmark/shared/initials";
import { splitLinks } from "@overmark/shared/links";
import { splitBody } from "@overmark/shared/mentions";
import * as S from "../core/strings";
import { fullDate, relativeTime } from "../core/time";
import { IconAlert, IconCheck } from "./icons";

// Text written by people (widget design §9): every value is a text node or a DOM property.
// Bodies are split into text, mention spans and checked links; names carry their markers.

export function Body({
  body,
  mentions,
  class: cls = "body",
}: {
  body: string;
  mentions: readonly Person[];
  class?: string;
}) {
  return (
    <p class={`${cls} user-text`} dir="auto">
      {splitBody(body, mentions).map((seg, i) =>
        "mention" in seg ? (
          <span key={i} class="mention">
            @{seg.mention.name}
          </span>
        ) : (
          splitLinks(seg.text).map((part, j) =>
            "href" in part ? (
              <a
                key={`${i}.${j}`}
                href={part.href}
                target="_blank"
                rel="noopener noreferrer nofollow ugc"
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

/** Plain text of a body for one-line previews and labels: mentions as `@name`. */
export function plainBody(body: string, mentions: readonly Person[]): string {
  return splitBody(body, mentions)
    .map((s) => ("mention" in s ? `@${s.mention.name}` : s.text))
    .join("");
}

/** The marker after a name: "Guest" for guests, "API" for API keys (§9). */
export const markerOf = (type: PrincipalRef["type"] | "user" | "guest") =>
  type === "guest" ? S.guestRole : type === "api_key" ? S.api : null;

export function Author({
  who,
  class: cls = "author",
}: {
  who: Pick<PrincipalRef, "type" | "name">;
  class?: string;
}) {
  const marker = markerOf(who.type);
  return (
    <span class={cls}>
      <span class="name truncate user-text" dir="auto">
        {who.name}
      </span>
      {marker && <span class="chip">{marker}</span>}
    </span>
  );
}

export function Time({ iso }: { iso: string }) {
  return (
    <time class="time" dateTime={iso} title={fullDate(iso)}>
      {relativeTime(iso)}
    </time>
  );
}

export function Avatar({ name }: { name: string }) {
  return (
    <span class="avatar user-text" aria-hidden="true">
      {initials(name)}
    </span>
  );
}

/** The 20 px glyph of a list row: the pin number, or a check for resolved threads. */
export function Glyph({ n, status }: { n: number | null; status: string }) {
  return (
    <span class={`glyph s-${status}`} aria-hidden="true">
      {status === "resolved" ? <IconCheck /> : n !== null ? n : "·"}
    </span>
  );
}

/** An inline error next to the control that failed (§7.3, §10.2). */
export function ErrorLine({ text, id }: { text: string | null | undefined; id?: string }) {
  if (!text) return null;
  return (
    <p class="field-error" id={id} role="alert">
      <IconAlert />
      {text}
    </p>
  );
}
