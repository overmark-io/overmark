import { ApiError } from "@overmark/shared";

// A small in-memory fixed-window limiter for the invite and comment endpoints (design §8.3,
// comments design §8.5). Per process:
// with N instances the effective limit is N times higher, acceptable because invite tokens
// cannot be guessed and these limits only damp abuse.

export interface RateLimit {
  max: number;
  windowMs: number;
}

export interface RateLimits {
  inviteLookup: RateLimit;
  signupIpDay: RateLimit;
  signupGlobalHour: RateLimit;
  accountEmailAddress: RateLimit;
  magicSignInAddress: RateLimit;
  orgCreateUser: RateLimit;
  inviteEmailsTrial: RateLimit;
  exportOrg: RateLimit;

  inviteAccept: RateLimit;
  inviteCreate: RateLimit;
  /** Comment and reply writes, per principal; API keys exempt (their own limit applies). */
  commentWrite: RateLimit;
  /** Comment reads, per principal; API keys exempt. */
  commentRead: RateLimit;
  /** Lists with `q`, per principal, keys included. */
  commentSearch: RateLimit;
  /** Newly mentioned people, per principal (cost = how many), keys included. */
  mention: RateLimit;
  /** Every widget request (`/w/…`), preflight and `/config` included, per address. */
  widgetIp: RateLimit;
  /** Widget writes, per address. */
  widgetWriteIp: RateLimit;
  /** Widget `session` calls that create a guest, per address. */
  widgetSessionIp: RateLimit;
  /** Public guests created, per project. */
  widgetGuestsProject: RateLimit;
  /** Comments and replies by public guests, per project. */
  publicWritesProject: RateLimit;
  /** Account sign-in to the widget: every connect POST and the code redemption, per address. */
  widgetConnectIp: RateLimit;
  /** Instance admin's user lookup by email (dashboard design SA6), per actor. */
  instanceLookup: RateLimit;
  /** Screenshot uploads, per principal; API keys exempt (screenshots design §3.5). */
  uploadWrite: RateLimit;
  /** Uploaded KiB per principal (cost = ⌈bytes / 1024⌉), keys included. */
  uploadBytes: RateLimit;
  /** Screenshot uploads, per address. */
  uploadIp: RateLimit;
  /** Uploaded KiB by public guests, per project, counted once the upload is written. */
  uploadBytesProject: RateLimit;
  /** Screenshot reads, per principal, keys included. */
  attachmentRead: RateLimit;
  /** `PUT /me/notifications`, per user (notifications design §8). */
  notificationPrefs: RateLimit;
  /** Unsubscribe page and one-click POST, per address. */
  unsubscribeIp: RateLimit;
  /** Guest email links from the widget, per guest. */
  guestEmailLink: RateLimit;
  /** Guest email page submissions, per address. */
  guestEmailIp: RateLimit;
  /** Confirmation emails per address asked for (key: SHA-256 of the lower-cased address). */
  guestEmailAddress: RateLimit;
  /** Logo uploads and removals, per principal. */
  logoWrite: RateLimit;
  /** Public logo reads, per address. */
  logoRead: RateLimit;
  /** 401s on `/mcp`, per address (MCP design §7); past it, 429. */
  mcpUnauthIp: RateLimit;
  /** Webhook writes (create, change, delete, reveal, rotate), per user (MCP design §7). */
  webhookManage: RateLimit;
  /** Webhook test sends and redeliveries, per user. */
  webhookSend: RateLimit;
  billingCheckout: RateLimit;
  billingPortal: RateLimit;
  billingPlan: RateLimit;
  billingWebhookIp: RateLimit;
  billingLookup: RateLimit;
}

export const DEFAULT_RATE_LIMITS: RateLimits = {
  signupIpDay: { max: 10, windowMs: 24 * 3600_000 },
  signupGlobalHour: { max: 300, windowMs: 1 * 3600_000 },
  magicSignInAddress: { max: 20, windowMs: 24 * 3600_000 },
  accountEmailAddress: { max: 3, windowMs: 24 * 3600_000 },
  orgCreateUser: { max: 5, windowMs: 24 * 3600_000 },
  inviteEmailsTrial: { max: 20, windowMs: 24 * 3600_000 },
  exportOrg: { max: 2, windowMs: 1 * 3600_000 },
  inviteLookup: { max: 30, windowMs: 60_000 },
  inviteAccept: { max: 10, windowMs: 60_000 },
  inviteCreate: { max: 30, windowMs: 60 * 60_000 },
  commentWrite: { max: 20, windowMs: 60_000 },
  commentRead: { max: 300, windowMs: 60_000 },
  commentSearch: { max: 30, windowMs: 60_000 },
  mention: { max: 60, windowMs: 60 * 60_000 },
  widgetIp: { max: 600, windowMs: 60_000 },
  widgetWriteIp: { max: 60, windowMs: 60_000 },
  widgetSessionIp: { max: 10, windowMs: 60 * 60_000 },
  widgetGuestsProject: { max: 60, windowMs: 60 * 60_000 },
  publicWritesProject: { max: 300, windowMs: 60 * 60_000 },
  widgetConnectIp: { max: 30, windowMs: 10 * 60_000 },
  instanceLookup: { max: 30, windowMs: 60_000 },
  uploadWrite: { max: 12, windowMs: 10 * 60_000 },
  uploadBytes: { max: 40_960, windowMs: 60 * 60_000 },
  uploadIp: { max: 30, windowMs: 10 * 60_000 },
  uploadBytesProject: { max: 204_800, windowMs: 60 * 60_000 },
  attachmentRead: { max: 600, windowMs: 60_000 },
  notificationPrefs: { max: 60, windowMs: 10 * 60_000 },
  unsubscribeIp: { max: 60, windowMs: 60_000 },
  guestEmailLink: { max: 10, windowMs: 60 * 60_000 },
  guestEmailIp: { max: 10, windowMs: 60 * 60_000 },
  guestEmailAddress: { max: 3, windowMs: 24 * 60 * 60_000 },
  logoWrite: { max: 20, windowMs: 60 * 60_000 },
  // Mail image proxies fetch for many recipients from few addresses (review R10); the route is
  // one indexed lookup with 304s.
  logoRead: { max: 6000, windowMs: 60_000 },
  mcpUnauthIp: { max: 30, windowMs: 60_000 },
  webhookManage: { max: 60, windowMs: 10 * 60_000 },
  billingCheckout: { max: 10, windowMs: 600000 },
  billingPortal: { max: 10, windowMs: 600000 },
  billingPlan: { max: 5, windowMs: 3600000 },
  billingWebhookIp: { max: 600, windowMs: 60000 },
  billingLookup: { max: 10, windowMs: 600000 },
  webhookSend: { max: 10, windowMs: 60_000 },
};

/**
 * Every `max` multiplied by `scale` (`OVERMARK_RATE_LIMIT_SCALE`, widget design §4.6): the demo
 * harness and browser tests make many requests from one address. Never used in production.
 */
export function scaleRateLimits(limits: RateLimits, scale: number): RateLimits {
  const out = {} as RateLimits;
  for (const [bucket, limit] of Object.entries(limits) as [keyof RateLimits, RateLimit][]) {
    out[bucket] = { max: Math.round(limit.max * scale), windowMs: limit.windowMs };
  }
  return out;
}

export interface Limiter {
  /**
   * Counts `cost` hits (default 1) for `key`; throws 429 `rate_limited` (with `retryAfter`) when
   * that takes it over the limit.
   */
  hit(bucket: keyof RateLimits, key: string, cost?: number): void;
}

export function createLimiter(
  limits: RateLimits,
  now: () => number = Date.now,
): Limiter & { /** Windows held in memory (tests). */ size(): number } {
  // Each entry remembers its own window, so the sweep keeps it only as long as its bucket needs
  // (a 24 h bucket a day, a per-minute one a minute; review R6).
  const windows = new Map<string, { start: number; count: number; windowMs: number }>();
  let lastSweep = now();
  return {
    size: () => windows.size,
    hit(bucket, key, cost = 1) {
      const { max, windowMs } = limits[bucket];
      const t = now();
      if (t - lastSweep > 60_000) {
        for (const [k, w] of windows) if (t - w.start >= w.windowMs) windows.delete(k);
        lastSweep = t;
      }
      const id = `${bucket}|${key}`;
      let w = windows.get(id);
      if (!w || t - w.start >= windowMs) {
        w = { start: t, count: 0, windowMs };
        windows.set(id, w);
      }
      w.count += cost;
      if (w.count > max) {
        const retryAfter = Math.max(1, Math.ceil((w.start + windowMs - t) / 1000));
        throw new ApiError("rate_limited", "Too many requests; try again later.", { retryAfter });
      }
    },
  };
}
