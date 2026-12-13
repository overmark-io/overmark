import { z } from "zod";
import { idSchema } from "./api";
import { COMMENT_LIMITS, type ScreenshotType } from "./limits";
import { multiLine, singleLine } from "./text";

// Comments and replies over HTTP (comments design §8.1): limits, request schemas and the
// response shapes. Every string is `singleLine` or `multiLine`; every object is strict.

export { COMMENT_LIMITS, SCREENSHOT_LIMITS, type ScreenshotType } from "./limits";

export const COMMENT_STATUSES = ["open", "in_progress", "resolved"] as const;
export type CommentStatus = (typeof COMMENT_STATUSES)[number];
export const commentStatusSchema = z.enum(COMMENT_STATUSES);

export const METADATA_KEY = /^[A-Za-z0-9_.-]{1,40}$/;

const byteLength = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length;

export const commentBodyText = multiLine(COMMENT_LIMITS.body);

export const anchorSchema = z
  .object({
    selector: singleLine(COMMENT_LIMITS.selector),
    xpath: singleLine(COMMENT_LIMITS.xpath),
    textSnippet: multiLine(COMMENT_LIMITS.textSnippet),
    offsetX: z.number().min(0).max(1),
    offsetY: z.number().min(0).max(1),
  })
  .strict();

export const viewportSchema = z
  .object({
    w: z.number().int().min(1).max(COMMENT_LIMITS.viewport),
    h: z.number().int().min(1).max(COMMENT_LIMITS.viewport),
    dpr: z.number().min(COMMENT_LIMITS.dprMin).max(COMMENT_LIMITS.dprMax),
    scrollX: z.number().int().min(-COMMENT_LIMITS.scroll).max(COMMENT_LIMITS.scroll),
    scrollY: z.number().int().min(-COMMENT_LIMITS.scroll).max(COMMENT_LIMITS.scroll),
  })
  .strict();

export const consoleEntrySchema = z
  .object({
    level: z.enum(["error", "warn", "info", "log", "debug"]),
    message: multiLine(COMMENT_LIMITS.consoleMessage),
    source: singleLine(COMMENT_LIMITS.consoleSource).optional(),
    at: z.iso.datetime({ offset: true }).optional(),
  })
  .strict();

export type ConsoleEntry = z.infer<typeof consoleEntrySchema>;

export const consoleLogsSchema = z
  .array(consoleEntrySchema)
  .max(COMMENT_LIMITS.consoleEntries)
  .refine((logs) => byteLength(logs) <= COMMENT_LIMITS.consoleBytes, {
    message: `must serialise to at most ${COMMENT_LIMITS.consoleBytes} bytes`,
  });

const metadataValue = z.union([
  singleLine(COMMENT_LIMITS.metadataValue),
  z.number(),
  z.boolean(),
  z.null(),
]);

export type MetadataValue = string | number | boolean | null;

/**
 * Keys that name parts of a JavaScript object, refused rather than dropped (review L7). Checked
 * on the raw object: `z.record` skips `__proto__` before its key schema sees it.
 */
const RESERVED_METADATA_KEYS = new Set(["__proto__", "constructor", "prototype"]);

const noReservedKeys = z
  .unknown()
  .refine(
    (value) =>
      typeof value !== "object" ||
      value === null ||
      !Object.keys(value).some((key) => RESERVED_METADATA_KEYS.has(key)),
    { message: "reserved metadata key (__proto__, constructor, prototype)" },
  );

export const metadataSchema = noReservedKeys.pipe(
  z
    .record(z.string().regex(METADATA_KEY, { message: "invalid metadata key" }), metadataValue)
    .refine((m) => Object.keys(m).length <= COMMENT_LIMITS.metadataKeys, {
      message: `at most ${COMMENT_LIMITS.metadataKeys} keys`,
    })
    .refine((m) => byteLength(m) <= COMMENT_LIMITS.metadataBytes, {
      message: `must serialise to at most ${COMMENT_LIMITS.metadataBytes} bytes`,
    }),
);

const fraction = z.number().min(0).max(1);

/** The pinned element's box as fractions of the screenshot (screenshots design §3.1). */
export const highlightSchema = z
  .object({ x: fraction, y: fraction, w: fraction.gt(0), h: fraction.gt(0) })
  .strict()
  .refine((r) => r.x + r.w <= 1.0001 && r.y + r.h <= 1.0001, { message: "outside the image" });

/** The click point as fractions of the screenshot. */
export const pointSchema = z.object({ x: fraction, y: fraction }).strict();

/** `screenshot` of a comment create: claims an upload of the same principal (§3.6). */
export const screenshotInput = z
  .object({
    uploadId: idSchema,
    highlight: highlightSchema.optional(),
    point: pointSchema.optional(),
  })
  .strict();

export type ScreenshotInput = z.infer<typeof screenshotInput>;

export const createCommentBody = z
  .object({
    body: commentBodyText,
    url: singleLine(COMMENT_LIMITS.url),
    pageTitle: singleLine(COMMENT_LIMITS.pageTitle).optional(),
    anchor: anchorSchema.optional(),
    viewport: viewportSchema.optional(),
    userAgent: singleLine(COMMENT_LIMITS.userAgent).optional(),
    consoleLogs: consoleLogsSchema.optional(),
    metadata: metadataSchema.optional(),
    screenshot: screenshotInput.optional(),
  })
  .strict();

export type CreateCommentBody = z.infer<typeof createCommentBody>;

export const updateCommentBody = z
  .object({
    body: commentBodyText.optional(),
    status: commentStatusSchema.optional(),
    assigneeId: idSchema.nullable().optional(),
  })
  .strict()
  .refine((b) => b.body !== undefined || b.status !== undefined || b.assigneeId !== undefined, {
    message: "send at least one of body, status, assigneeId",
  });

export type UpdateCommentBody = z.infer<typeof updateCommentBody>;

export const replyBody = z.object({ body: commentBodyText }).strict();

const statusList = z
  .string()
  .max(40)
  .transform((value, ctx) => {
    const parts = [...new Set(value.split(","))];
    for (const part of parts) {
      if (!(COMMENT_STATUSES as readonly string[]).includes(part)) {
        ctx.addIssue({ code: "custom", message: "status must be open, in_progress or resolved" });
        return z.NEVER;
      }
    }
    return parts as CommentStatus[];
  });

const authorFilter = z
  .string()
  .max(80)
  .transform((value, ctx) => {
    if (value === "me") return { me: true as const };
    const m = /^(user|guest|api_key):([A-Za-z0-9_-]{1,64})$/.exec(value);
    if (!m) {
      ctx.addIssue({ code: "custom", message: "author is me or <type>:<id>" });
      return z.NEVER;
    }
    return { type: m[1] as "user" | "guest" | "api_key", id: m[2] as string };
  });

const assigneeFilter = z.union([z.literal("me"), z.literal("none"), idSchema]);

export const listCommentsQuery = z
  .object({
    status: statusList.optional(),
    url: singleLine(COMMENT_LIMITS.url).optional(),
    match: z.enum(["path", "exact"]).optional(),
    assignee: assigneeFilter.optional(),
    author: authorFilter.optional(),
    q: singleLine(COMMENT_LIMITS.searchMax)
      .pipe(z.string().min(COMMENT_LIMITS.searchMin))
      .optional(),
    /** Only threads with activity after this instant (`last_activity_at > since`). */
    since: z
      .string()
      .max(40)
      .refine((v) => isIsoInstant(v), { message: "must be an ISO date-time" })
      .optional(),
    cursor: singleLine(COMMENT_LIMITS.cursor).optional(),
    limit: z.coerce.number().int().min(1).max(COMMENT_LIMITS.listLimit).optional(),
  })
  .strict();

export type ListCommentsQuery = z.infer<typeof listCommentsQuery>;

export const peopleQuery = z
  .object({
    q: singleLine(COMMENT_LIMITS.peopleQuery).optional(),
    limit: z.coerce.number().int().min(1).max(COMMENT_LIMITS.peopleLimit).optional(),
    /** Only users or only guests (the widget's assignee menu asks for users). */
    type: z.enum(["user", "guest"]).optional(),
    /**
     * One person by `user:<id>` or `guest:<id>` (the dashboard's filter chip names the person it
     * filters by). Answered from the same list, so nobody unlisted can be looked up.
     */
    id: z
      .string()
      .regex(/^(?:user|guest):[A-Za-z0-9_-]{1,64}$/)
      .transform((v) => {
        const at = v.indexOf(":");
        return { type: v.slice(0, at) as "user" | "guest", id: v.slice(at + 1) };
      })
      .optional(),
  })
  .strict();

export type PrincipalType = "user" | "guest" | "api_key";

export interface PrincipalRef {
  type: PrincipalType;
  id: string;
  name: string;
}

/** Someone who can be mentioned or assigned. Never carries an email. */
export interface Person {
  type: "user" | "guest";
  id: string;
  name: string;
  staff: boolean;
}

export interface CommentAnchor {
  selector: string;
  xpath: string;
  textSnippet: string;
  offsetX: number;
  offsetY: number;
}

export interface CommentViewport {
  w: number;
  h: number;
  dpr: number;
  scrollX: number;
  scrollY: number;
}

export interface Screenshot {
  id: string;
  /** Absolute REST URL (`<PUBLIC_URL>/api/v1/attachments/<id>`); needs the caller's credentials. */
  url: string;
  contentType: ScreenshotType;
  width: number;
  height: number;
  size: number;
  highlight: { x: number; y: number; w: number; h: number } | null;
  point: { x: number; y: number } | null;
  createdAt: string;
}

/** An image the server stored that no comment has claimed yet (`POST …/uploads`). */
export interface Upload {
  id: string;
  contentType: ScreenshotType;
  width: number;
  height: number;
  size: number;
  expiresAt: string;
}

export interface Comment {
  id: string;
  projectId: string;
  author: PrincipalRef;
  body: string;
  mentions: Person[];
  status: CommentStatus;
  assignee: { id: string; name: string } | null;
  resolvedAt: string | null;
  resolvedBy: PrincipalRef | null;
  url: string;
  urlOrigin: string;
  urlPath: string;
  pageTitle: string | null;
  anchor: CommentAnchor | null;
  viewport: CommentViewport | null;
  replyCount: number;
  /** Microsecond precision. */
  lastActivityAt: string;
  createdAt: string;
  editedAt: string | null;
  /** Who made the last body edit; null when unedited or edited before this was recorded. */
  editedBy: PrincipalRef | null;
  /** Null for API keys. */
  unread: boolean | null;
  following: boolean | null;
  canManage: boolean;
  /** The comment's screenshot, from the database row (never from storage). */
  screenshot: Screenshot | null;
  /** Only on lists filtered by `url`: the query matched too. */
  exactPage?: boolean;
}

export interface CommentDetail extends Comment {
  /** Null / {} unless the caller is staff, an API key or the author. */
  userAgent: string | null;
  /** Everyone who may see the comment (screenshots design §12, owner answer 3). */
  consoleLogs: ConsoleEntry[];
  metadata: Record<string, MetadataValue>;
}

export interface Reply {
  id: string;
  commentId: string;
  author: PrincipalRef;
  body: string;
  mentions: Person[];
  createdAt: string;
  editedAt: string | null;
  /** Who made the last body edit; null when unedited or edited before this was recorded. */
  editedBy: PrincipalRef | null;
  canManage: boolean;
}

export interface CommentCounts {
  open: number;
  inProgress: number;
  resolved: number;
}

// Part B: read state, inbox, widget session (comments design §6.3, §7, §8.1, §8.2).

const DATETIME_US =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,6})?(Z|[+-]\d{2}:\d{2})$/;

/** An ISO date-time with up to six fraction digits, naming a real instant (else Postgres 500s). */
export function isIsoInstant(value: string): boolean {
  const m = DATETIME_US.exec(value);
  if (!m) return false;
  const [, y, mo, d, h, mi, s] = m.map(Number) as number[];
  if ((y as number) < 1 || (h as number) > 23 || (mi as number) > 59 || (s as number) > 59) {
    return false;
  }
  const date = new Date(Date.UTC(y as number, (mo as number) - 1, d as number));
  date.setUTCFullYear(y as number);
  return (
    date.getUTCFullYear() === y &&
    date.getUTCMonth() === (mo as number) - 1 &&
    date.getUTCDate() === d
  );
}

export const markReadBody = z
  .object({
    upTo: z
      .string()
      .max(40)
      .refine(isIsoInstant, { message: "must be an ISO date-time" })
      .optional(),
  })
  .strict();

export type MarkReadBody = z.infer<typeof markReadBody>;

export const INBOX_LISTS = ["mine", "following", "mentions"] as const;
export type InboxList = (typeof INBOX_LISTS)[number];

export const inboxQuery = z
  .object({
    list: z.enum(INBOX_LISTS),
    projectId: idSchema.optional(),
    unread: z.literal("true").optional(),
    cursor: singleLine(COMMENT_LIMITS.cursor).optional(),
    limit: z.coerce.number().int().min(1).max(COMMENT_LIMITS.listLimit).optional(),
  })
  .strict();

export type InboxQuery = z.infer<typeof inboxQuery>;

export const inboxCountsQuery = z.object({ projectId: idSchema.optional() }).strict();

/** Unread threads per list, each 0–100 (100 means "100 or more"). */
export interface InboxCounts {
  mine: number;
  following: number;
  mentions: number;
  total: number;
}

/** Most unread threads an inbox count reports. */
export const INBOX_COUNT_CAP = 100;

const personName = singleLine(COMMENT_LIMITS.authorName);
const inviteTokenText = z.string().min(10).max(200);

export const widgetSessionBody = z.union([
  z.object({}).strict(),
  z.object({ inviteToken: inviteTokenText, name: personName }).strict(),
  z.object({ name: personName, captchaToken: z.string().max(4096).optional() }).strict(),
  /** Account sign-in (widget design §4.6): the one-time code the connect popup handed over. */
  z.object({ connectCode: z.string().min(20).max(200) }).strict(),
]);

export type WidgetSessionBody = z.infer<typeof widgetSessionBody>;

export interface WidgetConfig {
  project: { id: string; name: string };
  settings: {
    triggers: unknown;
    access: { whoCanComment: "invited" | "anyone" };
    captcha: { required: boolean; provider: string | null; siteKey: string | null };
    /** `screenshots` is false while the instance's storage is not working (§3.8). */
    capture: { screenshots: boolean; console: boolean; maskInputs: boolean };
  };
  branding: { brandName: string; color: string; logoUrl: string | null };
}

export interface WidgetSession {
  actor: { type: "user" | "guest"; id: string; name: string; role: string };
  token: string | null;
  project: { id: string; name: string };
  can: { comment: boolean; moderate: boolean; seeAll: boolean; mention: boolean };
  /** When a widget token (`omw_…`) expires; null for guests and session bearers. */
  expiresAt: string | null;
}

/** The widget's list: always one page URL (comments design §8.2). */
export const widgetListQuery = z
  .object({
    url: singleLine(COMMENT_LIMITS.url),
    match: z.enum(["path", "exact"]).optional(),
    status: statusList.optional(),
    cursor: singleLine(COMMENT_LIMITS.cursor).optional(),
    limit: z.coerce.number().int().min(1).max(COMMENT_LIMITS.listLimit).optional(),
  })
  .strict();
