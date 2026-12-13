import type { ReactNode } from "react";
import type { DigestLine, DigestThread } from "../../notifications/digest-model";
import { linkColor } from "../contrast";

// Pieces of the notification email (notifications design §5): user text only ever as React text
// nodes (escaped), line breaks as <br/>, never linkified.

const MUTED = "#6b7280";
const QUOTE_BORDER = "#e4e4e7";
const STATUS_LABELS = { open: "Open", in_progress: "In progress", resolved: "Resolved" } as const;

/** Text with its line breaks as `<br/>`; nothing else is interpreted. */
export function Lines({ text }: { text: string }) {
  const parts = text.split("\n");
  return (
    <>
      {parts.map((part, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: static list of text lines
        <span key={i}>
          {i > 0 ? <br /> : null}
          {part}
        </span>
      ))}
    </>
  );
}

/** A quoted excerpt of a comment or reply. */
export function Quote({ text }: { text: string }) {
  return (
    <blockquote
      style={{
        margin: "0 0 16px",
        padding: "4px 0 4px 12px",
        borderLeft: `3px solid ${QUOTE_BORDER}`,
        color: "#374151",
        whiteSpace: "normal",
      }}
    >
      <Lines text={text} />
    </blockquote>
  );
}

/** "Pricing · shop.example.com/pricing" or just the address. */
export function PageLine({ page }: { page: DigestThread["page"] }) {
  return (
    <p style={{ margin: "0 0 12px", color: MUTED, fontSize: 14, lineHeight: "20px" }}>
      {page.title ? `${page.title} · ${page.display}` : page.display}
    </p>
  );
}

export function ScreenshotNote() {
  return (
    <p style={{ margin: "0 0 16px", color: MUTED, fontSize: 14, lineHeight: "20px" }}>
      Has a screenshot
    </p>
  );
}

const VERBS: Record<DigestLine["reason"], string> = {
  new_comment: "commented",
  reply: "replied",
  mention: "mentioned you",
  assigned: "assigned this to you",
  resolved: "resolved this",
};

/** "14:02 UTC" for today-ish times, else "22 Nov, 14:02 UTC". */
export function formatTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "UTC",
    hour12: false,
  })
    .format(date)
    .concat(" UTC");
}

function TextLink({ href, color, children }: { href: string; color: string; children: ReactNode }) {
  return (
    <a href={href} style={{ color: linkColor(color), textDecoration: "underline" }}>
      {children}
    </a>
  );
}

/** One thread of a digest: page, status, the lines with quotes, then its links. */
export function ThreadBlock({ thread, color }: { thread: DigestThread; color: string }) {
  return (
    <div style={{ margin: "0 0 24px", paddingTop: 16, borderTop: `1px solid ${QUOTE_BORDER}` }}>
      <p style={{ margin: "0 0 4px", fontWeight: 600 }}>
        {thread.page.title ?? thread.page.display}
        <span style={{ color: MUTED, fontWeight: 400, fontSize: 14 }}>
          {" · "}
          {STATUS_LABELS[thread.status]}
        </span>
      </p>
      {thread.page.title ? (
        <p style={{ margin: "0 0 12px", color: MUTED, fontSize: 14, lineHeight: "20px" }}>
          {thread.page.display}
        </p>
      ) : null}
      {thread.lines.map((line, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: lines have no identity of their own
        <div key={i}>
          <p style={{ margin: "0 0 4px", fontSize: 14, lineHeight: "20px" }}>
            <strong>{line.actorName}</strong> {VERBS[line.reason]}
            <span style={{ color: MUTED }}> · {formatTime(line.at)}</span>
          </p>
          {line.excerpt ? <Quote text={line.excerpt} /> : null}
        </div>
      ))}
      {thread.hasScreenshot ? <ScreenshotNote /> : null}
      <p style={{ margin: 0, fontSize: 14, lineHeight: "20px" }}>
        {thread.dashboardUrl ? (
          <TextLink href={thread.dashboardUrl} color={color}>
            Open
          </TextLink>
        ) : null}
        {thread.dashboardUrl && thread.page.siteUrl ? " · " : null}
        {thread.page.siteUrl ? (
          <TextLink href={thread.page.siteUrl} color={color}>
            View on site
          </TextLink>
        ) : null}
      </p>
    </div>
  );
}
