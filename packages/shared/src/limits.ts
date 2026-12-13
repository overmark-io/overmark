// Comment limits (comments design §8.1). Its own file without zod, so the widget can import it
// at runtime (widget design §3.1); `comments.ts` re-exports it.

export const COMMENT_LIMITS = {
  body: 10_000,
  url: 2048,
  pageTitle: 300,
  selector: 1000,
  xpath: 1000,
  textSnippet: 500,
  userAgent: 500,
  viewport: 20_000,
  scroll: 10_000_000,
  dprMin: 0.1,
  dprMax: 10,
  consoleEntries: 50,
  consoleMessage: 500,
  consoleSource: 300,
  consoleBytes: 16_384,
  metadataKeys: 20,
  metadataValue: 500,
  metadataBytes: 4096,
  repliesPerThread: 200,
  authorName: 80,
  listLimit: 100,
  listDefault: 50,
  searchMin: 2,
  searchMax: 100,
  peopleLimit: 20,
  peopleQuery: 80,
  cursor: 200,
} as const;

/**
 * Screenshot uploads (screenshots design §3.1): the server refuses anything outside these, and
 * the widget fits its capture inside them before encoding.
 */
export const SCREENSHOT_LIMITS = {
  maxBytes: 2_097_152,
  minSide: 16,
  maxSide: 4096,
  maxPixels: 8_388_608,
  types: ["image/webp", "image/png", "image/jpeg"],
  pendingPerPrincipal: 5,
  pendingMinutes: 60,
} as const;

export type ScreenshotType = (typeof SCREENSHOT_LIMITS.types)[number];

/**
 * Logos for emails (notifications design §6.1): one per organization, optional per project.
 * The server refuses anything outside these; the dashboard checks type and size first.
 */
export const LOGO_LIMITS = {
  maxBytes: 262_144,
  minSide: 16,
  maxSide: 2048,
  maxPixels: 4_194_304,
  types: ["image/png", "image/jpeg", "image/webp"],
} as const;

export type LogoType = (typeof LOGO_LIMITS.types)[number];

/**
 * Webhooks (MCP and webhooks design §3.1). `backoffSeconds[n - 1]` is the wait after failed
 * attempt n; after `maxAttempts` the delivery fails for good.
 */
export const WEBHOOK_LIMITS = {
  perProject: 10,
  urlMax: 2048,
  descriptionMax: 100,
  payloadMaxBytes: 65_536,
  responseExcerptBytes: 1024,
  connectTimeoutMs: 5000,
  totalTimeoutMs: 10_000,
  maxAttempts: 8,
  backoffSeconds: [5, 300, 1800, 7200, 18_000, 36_000, 36_000],
  disableAfterHours: 72,
  disableMinFailures: 10,
  retentionDays: 30,
  pendingPerEndpoint: 10_000,
  rotateGraceHoursDefault: 24,
  rotateGraceHoursMax: 72,
  leaseSeconds: 60,
  batch: 8,
  /** Most a `Retry-After` (429/503) may push the next attempt out. */
  retryAfterMaxSeconds: 3600,
  /** Most a delivery list returns per page. */
  deliveriesMax: 50,
  /** Longest an endpoint is left alone after a failed attempt (review S3). */
  pauseMaxSeconds: 300,
  /** Rows the hourly cleanup deletes per statement (review N8). */
  cleanupBatch: 5000,
} as const;
