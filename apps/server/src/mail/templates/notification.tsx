import {
  type DigestModel,
  type DigestThread,
  excerpt,
  isSingle,
  updateCount,
} from "../../notifications/digest-model";
import type { Branding } from "../../services/branding";
import { EmailButton, type EmailFooter, EmailHeading, EmailLayout, EmailText } from "./layout";
import { PageLine, Quote, ScreenshotNote, ThreadBlock } from "./parts";

// The notification email (notifications design §5): one thread with one line is that event's
// email; anything more is a digest. Guests get no dashboard link and no "Manage notifications".

const REASON_SENTENCE: Record<DigestThread["lines"][number]["reason"], string> = {
  new_comment: "you work on this project",
  reply: "you follow this thread",
  mention: "you were mentioned",
  assigned: "it was assigned to you",
  resolved: "you wrote this comment",
};

function footerOf(model: DigestModel, single: boolean): EmailFooter {
  const line = model.threads[0]?.lines[0];
  let reason = "you follow or work on these threads";
  if (single && line) {
    reason =
      line.reason === "new_comment"
        ? `you work on ${model.project.name}`
        : REASON_SENTENCE[line.reason];
  }
  return { reason, unsubscribeUrl: model.unsubscribeUrl, manageUrl: model.manageUrl };
}

function Single({ model, branding }: { model: DigestModel; branding: Branding }) {
  const thread = model.threads[0] as DigestThread;
  const line = thread.lines[0] as DigestThread["lines"][number];
  const guest = model.recipient.kind === "guest";
  const actor = <strong>{line.actorName}</strong>;
  const pageName = thread.page.title ?? thread.page.display;
  let heading = (
    <>
      {actor} commented on {pageName}
    </>
  );
  let button = "Open comment";
  if (line.reason === "reply") {
    heading = <>{actor} replied</>;
    button = "Open thread";
  } else if (line.reason === "mention") {
    heading = <>{actor} mentioned you</>;
    button = "Open thread";
  } else if (line.reason === "assigned") {
    heading = <>{actor} assigned this to you</>;
  } else if (line.reason === "resolved") {
    heading = <>{actor} resolved your comment</>;
  }
  const href = guest ? thread.page.siteUrl : thread.dashboardUrl;
  return (
    <>
      <EmailHeading>{heading}</EmailHeading>
      <PageLine page={thread.page} />
      {line.reason === "reply" ? (
        <EmailText muted>
          On:{" "}
          {thread.topic.length > 80 ? `${[...thread.topic].slice(0, 80).join("")}…` : thread.topic}
        </EmailText>
      ) : null}
      {line.excerpt ? <Quote text={line.excerpt} /> : null}
      {thread.hasScreenshot ? <ScreenshotNote /> : null}
      {href ? (
        <EmailButton href={href} color={branding.color}>
          {guest ? "View on site" : button}
        </EmailButton>
      ) : null}
      {!guest && thread.page.siteUrl ? (
        <EmailText muted>
          <a href={thread.page.siteUrl} style={{ color: "#6b7280" }}>
            View on site
          </a>
        </EmailText>
      ) : null}
    </>
  );
}

function Digest({ model, branding }: { model: DigestModel; branding: Branding }) {
  const n = updateCount(model);
  return (
    <>
      <EmailHeading>
        {n} updates on {model.project.name}
      </EmailHeading>
      {model.threads.map((thread) => (
        <ThreadBlock key={thread.commentId} thread={thread} color={branding.color} />
      ))}
      {model.more > 0 ? (
        <EmailText muted>
          and {model.more} more {model.more === 1 ? "update" : "updates"}
        </EmailText>
      ) : null}
      {model.inboxUrl ? (
        <EmailButton href={model.inboxUrl} color={branding.color}>
          Open inbox
        </EmailButton>
      ) : null}
    </>
  );
}

export function Notification({ branding, model }: { branding: Branding; model: DigestModel }) {
  const single = isSingle(model);
  const preview = single
    ? (model.threads[0]?.lines[0]?.excerpt ?? `Update on ${model.project.name}`)
    : `${updateCount(model)} updates on ${model.project.name}`;
  return (
    <EmailLayout
      branding={branding}
      preview={preview.slice(0, 140)}
      footer={footerOf(model, single)}
    >
      {single ? (
        <Single model={model} branding={branding} />
      ) : (
        <Digest model={model} branding={branding} />
      )}
    </EmailLayout>
  );
}

/** One line, cut at a word boundary (subjects, the "On:" context). */
const cut = (text: string, max: number) => excerpt(text.replace(/\s+/g, " ").trim(), max);

/** Subjects of §5.2. */
export function notificationSubject(model: DigestModel): string {
  if (!isSingle(model)) return `${updateCount(model)} updates on ${model.project.name}`;
  const thread = model.threads[0] as DigestThread;
  const line = thread.lines[0] as DigestThread["lines"][number];
  const project = model.project.name;
  switch (line.reason) {
    case "new_comment":
      return `New comment on ${project}: "${cut(line.excerpt ?? thread.topic, 60)}"`;
    case "reply":
      return `${line.actorName} replied on ${thread.page.title ?? thread.page.display}`;
    case "mention":
      return `${line.actorName} mentioned you on ${project}`;
    case "assigned":
      return `${line.actorName} assigned you a comment on ${project}`;
    case "resolved":
      return `${line.actorName} resolved your comment on ${project}`;
  }
}
