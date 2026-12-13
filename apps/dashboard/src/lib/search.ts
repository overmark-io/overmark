// Search-param parsers (dashboard design §2.2): hand-written, no zod in the initial chunk.
// Unknown keys are dropped; bad values fall back to the default.

export interface SignInSearch {
  next?: string;
  notice?: "signed-out" | "password-changed";
}

const NOTICES = new Set(["signed-out", "password-changed"]);

export function parseSignInSearch(raw: Record<string, unknown>): SignInSearch {
  const out: SignInSearch = {};
  if (typeof raw.next === "string" && raw.next.length <= 512) out.next = raw.next;
  if (typeof raw.notice === "string" && NOTICES.has(raw.notice)) {
    out.notice = raw.notice as SignInSearch["notice"];
  }
  return out;
}

export interface ResetSearch {
  token?: string;
  error?: string;
}

export function parseResetSearch(raw: Record<string, unknown>): ResetSearch {
  const out: ResetSearch = {};
  if (typeof raw.token === "string" && /^[A-Za-z0-9._~-]{1,512}$/.test(raw.token)) {
    out.token = raw.token;
  }
  if (typeof raw.error === "string" && /^[A-Z_]{1,64}$/.test(raw.error)) out.error = raw.error;
  return out;
}

/** Path ids: the server's alphabet; anything else is the not-found screen. */
export const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
export const isId = (value: unknown): value is string =>
  typeof value === "string" && ID_PATTERN.test(value);

// Comments list (dashboard design §6.1). Defaults are omitted from the URL.

export type StatusValue = "open" | "in_progress" | "resolved";
const STATUS_ORDER: StatusValue[] = ["open", "in_progress", "resolved"];
export const DEFAULT_STATUS = "open,in_progress";

export interface CommentsSearch {
  /** Comma list in canonical order; absent = `open,in_progress`. */
  status?: string;
  page?: string;
  assignee?: string;
  author?: string;
  q?: string;
}

const AUTHOR = /^(?:me|(?:user|guest|api_key):[A-Za-z0-9_-]{1,64})$/;

/** A status list in canonical order, or null when any part is unknown or it is empty. */
export function canonicalStatus(value: string): string | null {
  const parts = new Set(value.split(","));
  if (parts.size === 0 || [...parts].some((p) => !STATUS_ORDER.includes(p as StatusValue))) {
    return null;
  }
  return STATUS_ORDER.filter((s) => parts.has(s)).join(",");
}

const hasControl = (value: string) => {
  for (let i = 0; i < value.length; i++) {
    const c = value.charCodeAt(i);
    if (c < 0x20 || c === 0x7f) return true;
  }
  return false;
};
const withoutControl = (value: string) =>
  Array.from(value, (ch) => (hasControl(ch) ? " " : ch)).join("");

/** A page filter: a path (`/pricing`) or a full http(s) URL, at most 2048 characters. */
export function validPage(value: string): boolean {
  if (value.length === 0 || value.length > 2048 || hasControl(value)) return false;
  if (value.startsWith("/")) return true;
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

export function parseCommentsSearch(raw: Record<string, unknown>): CommentsSearch {
  const out: CommentsSearch = {};
  if (typeof raw.status === "string") {
    const s = canonicalStatus(raw.status);
    if (s && s !== DEFAULT_STATUS) out.status = s;
  }
  if (typeof raw.page === "string" && validPage(raw.page.trim())) out.page = raw.page.trim();
  if (
    typeof raw.assignee === "string" &&
    (raw.assignee === "me" || raw.assignee === "none" || isId(raw.assignee))
  ) {
    out.assignee = raw.assignee;
  }
  if (typeof raw.author === "string" && AUTHOR.test(raw.author)) out.author = raw.author;
  if (typeof raw.q === "string") {
    const q = withoutControl(raw.q).trim();
    if (q.length >= 2 && q.length <= 100) out.q = q;
  }
  return out;
}

/** The API query of a list search: `page` becomes `url` + `match=path` (§6.1). */
export function listQuery(search: CommentsSearch): Record<string, string> {
  const query: Record<string, string> = { status: search.status ?? DEFAULT_STATUS };
  if (search.page) {
    query.url = search.page.startsWith("/") ? `https://page.invalid${search.page}` : search.page;
    query.match = "path";
  }
  if (search.assignee) query.assignee = search.assignee;
  if (search.author) query.author = search.author;
  if (search.q) query.q = search.q;
  return query;
}

/** Filters other than status are set (the "filtered" empty state, Clear filters). */
export const hasFilters = (s: CommentsSearch) => Boolean(s.page || s.assignee || s.author || s.q);

// Inbox (dashboard design §7).

export type InboxListName = "mine" | "following" | "mentions";

export interface InboxSearch {
  list?: Exclude<InboxListName, "mine">;
  /** `?unread=1` (a number, so the router writes it without quotes). */
  unread?: 1;
}

export function parseInboxSearch(raw: Record<string, unknown>): InboxSearch {
  const out: InboxSearch = {};
  if (raw.list === "following" || raw.list === "mentions") out.list = raw.list;
  if (raw.unread === "1" || raw.unread === 1) out.unread = 1;
  return out;
}

// Email preview (notifications design §7). The template id is checked against the list by the
// screen (the id list lives with zod in `@overmark/shared/notifications`, not in this chunk).

export interface EmailPreviewSearch {
  template?: string;
  project?: string;
  format?: "text";
}

export function parseEmailPreviewSearch(raw: Record<string, unknown>): EmailPreviewSearch {
  const out: EmailPreviewSearch = {};
  if (typeof raw.template === "string" && /^[a-z][a-z-]{0,47}$/.test(raw.template)) {
    out.template = raw.template;
  }
  if (isId(raw.project)) out.project = raw.project;
  if (raw.format === "text") out.format = "text";
  return out;
}
