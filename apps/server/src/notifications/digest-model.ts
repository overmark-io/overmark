import {
  type CommentStatus,
  type NotificationEvent,
  normalizePageUrl,
  type Person,
  splitBody,
  threadOnSiteUrl,
} from "@overmark/shared";

// The pure half of building a notification email (notifications design §2.3 steps 6–8, §5):
// items that are still true become lines, one per body with its highest reason, grouped into
// threads, capped, with excerpts. No database here; `digest.ts` feeds it what it loaded.

export type Reason = NotificationEvent;

/** Highest first (§2.3 step 7). */
export const REASON_ORDER: readonly Reason[] = [
  "assigned",
  "mention",
  "resolved",
  "reply",
  "new_comment",
];

export const MAX_THREADS = 50;
export const MAX_LINES = 100;
export const EXCERPT_MAX = 600;
export const PAGE_TITLE_MAX = 120;

export interface DigestLine {
  reason: Reason;
  actorName: string;
  /** ISO time of the event. */
  at: string;
  /** The body this line is about, as plain text (mentions as `@Name`), ≤ 600 characters. */
  excerpt: string | null;
}

export interface DigestThread {
  commentId: string;
  status: CommentStatus;
  /** The thread's opening comment as plain text, ≤ 600 characters (the "On: …" context). */
  topic: string;
  page: { title: string | null; display: string; siteUrl: string | null };
  /** `${PUBLIC_URL}/c/<id>` for users; null for guests. */
  dashboardUrl: string | null;
  hasScreenshot: boolean;
  lines: DigestLine[];
}

/** In memory only; never stored (the queue row's payload stays `{}`). */
export interface DigestModel {
  recipient: { kind: "user" | "guest" };
  project: { name: string };
  threads: DigestThread[];
  /** Lines left out by the caps ("and N more updates"). */
  more: number;
  unsubscribeUrl: string;
  /** `/account/notifications` for users; null for guests. */
  manageUrl: string | null;
  /** `/inbox` for users; null for guests. */
  inboxUrl: string | null;
}

/** One item that survived the send-time checks of §2.3 steps 2–6. */
export interface LiveItem {
  reason: Reason;
  commentId: string;
  replyId: string | null;
  actorName: string;
  at: string;
}

export interface CommentFacts {
  id: string;
  status: CommentStatus;
  body: string;
  url: string;
  pageTitle: string | null;
  hasScreenshot: boolean;
}

export interface ModelInput {
  recipient: { kind: "user" | "guest" };
  projectName: string;
  publicUrl: string;
  unsubscribeUrl: string;
  items: readonly LiveItem[];
  comments: ReadonlyMap<string, CommentFacts>;
  /** Reply bodies by reply id. */
  replies: ReadonlyMap<string, { body: string }>;
  /** Mentions the reader may see, by `commentId` or `commentId:replyId` (as `loadExtras`). */
  mentions: ReadonlyMap<string, Person[]>;
}

/** The first `max` characters, cut at a word boundary when one is near, with "…". */
export function excerpt(text: string, max = EXCERPT_MAX): string {
  const clean = text.replace(/\s+$/u, "");
  const chars = [...clean];
  if (chars.length <= max) return clean;
  const cut = chars.slice(0, max).join("");
  const space = cut.search(/\s\S*$/u);
  const head = space > max * 0.6 ? cut.slice(0, space) : cut;
  return `${head.replace(/[\s.,;:!?-]+$/u, "")}…`;
}

/** A body as plain text: visible mentions as `@Name`, unknown tokens literal. */
export function plainBody(body: string, mentions: readonly Person[]): string {
  return splitBody(body, mentions)
    .map((seg) => ("text" in seg ? seg.text : `@${seg.mention.name}`))
    .join("");
}

/**
 * The page as the email names it: its title, else host and path. Query and fragment stay out of
 * subjects and page lines (they can carry tokens or personal data and end up in mail logs and
 * lock-screen previews); only the "View on site" link keeps the full address.
 */
export function pageOf(url: string, title: string | null, commentId: string) {
  const normalized = normalizePageUrl(url);
  let display = url;
  if (normalized) {
    try {
      const u = new URL(normalized.url);
      display = `${u.host}${u.pathname}`;
    } catch {
      display = url;
    }
  } else {
    display = url.replace(/^[a-z][a-z0-9+.-]*:\/\//i, "").replace(/[?#].*$/s, "");
  }
  const trimmed = title?.trim() ?? "";
  return {
    title: trimmed.length > 0 ? excerpt(trimmed, PAGE_TITLE_MAX) : null,
    display: excerpt(display, 200),
    siteUrl: threadOnSiteUrl(url, commentId),
  };
}

const rank = (r: Reason) => REASON_ORDER.indexOf(r);

/**
 * Lines (one per body, highest reason, earliest time of that body's items), grouped by thread
 * in order of first appearance, capped at 50 threads and 100 lines. Null when nothing is left.
 */
export function buildModel(input: ModelInput): DigestModel | null {
  const byBody = new Map<string, LiveItem>();
  for (const item of input.items) {
    if (!input.comments.has(item.commentId)) continue;
    if (item.replyId !== null && !input.replies.has(item.replyId)) continue;
    const key = `${item.commentId}:${item.replyId ?? ""}`;
    const known = byBody.get(key);
    if (!known || rank(item.reason) < rank(known.reason)) {
      // The line keeps the earliest time of its body's items (ISO strings sort by time).
      const at = known && known.at < item.at ? known.at : item.at;
      byBody.set(key, { ...item, at });
    }
  }
  if (byBody.size === 0) return null;
  const threads = new Map<string, DigestThread>();
  const user = input.recipient.kind === "user";
  let lines = 0;
  let more = 0;
  for (const [key, item] of byBody) {
    const c = input.comments.get(item.commentId) as CommentFacts;
    let thread = threads.get(c.id);
    if (!thread) {
      if (threads.size >= MAX_THREADS) {
        more++;
        continue;
      }
      thread = {
        commentId: c.id,
        status: c.status,
        topic: excerpt(plainBody(c.body, input.mentions.get(c.id) ?? [])),
        page: pageOf(c.url, c.pageTitle, c.id),
        dashboardUrl: user ? `${input.publicUrl}/c/${c.id}` : null,
        hasScreenshot: c.hasScreenshot,
        lines: [],
      };
      threads.set(c.id, thread);
    }
    if (lines >= MAX_LINES) {
      more++;
      continue;
    }
    const body = item.replyId === null ? c.body : (input.replies.get(item.replyId)?.body ?? c.body);
    thread.lines.push({
      reason: item.reason,
      actorName: item.actorName,
      at: item.at,
      excerpt: excerpt(plainBody(body, input.mentions.get(key.replace(/:$/, "")) ?? [])),
    });
    lines++;
  }
  const kept = [...threads.values()].filter((t) => t.lines.length > 0);
  return {
    recipient: input.recipient,
    project: { name: input.projectName },
    threads: kept,
    more,
    unsubscribeUrl: input.unsubscribeUrl,
    manageUrl: user ? `${input.publicUrl}/account/notifications` : null,
    inboxUrl: user ? `${input.publicUrl}/inbox` : null,
  };
}

/** The number of lines in the email plus those left out. */
export const updateCount = (model: DigestModel) =>
  model.threads.reduce((n, t) => n + t.lines.length, 0) + model.more;

/** One thread with one line: the email of that event, not a digest (§5.2). */
export const isSingle = (model: DigestModel) =>
  model.threads.length === 1 && model.threads[0]?.lines.length === 1 && model.more === 0;
