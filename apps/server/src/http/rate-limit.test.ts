import { describe, expect, it } from "vitest";
import { createLimiter, DEFAULT_RATE_LIMITS, scaleRateLimits } from "./rate-limit";

describe("in-memory limiter", () => {
  it.each([
    "signupIpDay",
    "signupGlobalHour",
    "accountEmailAddress",
    "orgCreateUser",
    "inviteEmailsTrial",
    "exportOrg",
  ] as const)("%s uses a separate window per key", (bucket) => {
    let now = 0;
    const l = createLimiter(DEFAULT_RATE_LIMITS, () => now);
    const { max, windowMs } = DEFAULT_RATE_LIMITS[bucket];
    l.hit(bucket, "a", max);
    now = windowMs - 1;
    expect(() => l.hit(bucket, "a")).toThrow(expect.objectContaining({ code: "rate_limited" }));
    l.hit(bucket, "b");
    now++;
    l.hit(bucket, "a");
  });
  const limits = {
    ...DEFAULT_RATE_LIMITS,
    inviteLookup: { max: 2, windowMs: 1000 },
    inviteAccept: { max: 1, windowMs: 1000 },
    inviteCreate: { max: 1, windowMs: 1000 },
    commentWrite: { max: 1, windowMs: 1000 },
    commentRead: { max: 1, windowMs: 1000 },
    commentSearch: { max: 1, windowMs: 1000 },
    mention: { max: 3, windowMs: 1000 },
    widgetIp: { max: 1, windowMs: 1000 },
    widgetWriteIp: { max: 1, windowMs: 1000 },
    widgetSessionIp: { max: 1, windowMs: 1000 },
    widgetGuestsProject: { max: 1, windowMs: 1000 },
    publicWritesProject: { max: 1, windowMs: 1000 },
    widgetConnectIp: { max: 1, windowMs: 1000 },
    instanceLookup: { max: 1, windowMs: 1000 },
    uploadWrite: { max: 1, windowMs: 1000 },
    uploadBytes: { max: 1, windowMs: 1000 },
    uploadIp: { max: 1, windowMs: 1000 },
    uploadBytesProject: { max: 1, windowMs: 1000 },
    attachmentRead: { max: 1, windowMs: 1000 },
    notificationPrefs: { max: 1, windowMs: 1000 },
    unsubscribeIp: { max: 1, windowMs: 1000 },
    guestEmailLink: { max: 1, windowMs: 1000 },
    guestEmailIp: { max: 1, windowMs: 1000 },
    guestEmailAddress: { max: 1, windowMs: 1000 },
    logoWrite: { max: 1, windowMs: 1000 },
    logoRead: { max: 1, windowMs: 1000 },
    mcpUnauthIp: { max: 1, windowMs: 1000 },
    webhookManage: { max: 1, windowMs: 1000 },
    webhookSend: { max: 1, windowMs: 1000 },
  };

  it("allows max hits per window and key, then 429 with retryAfter; resets after the window", () => {
    let now = 0;
    const l = createLimiter(limits, () => now);
    l.hit("inviteLookup", "a");
    l.hit("inviteLookup", "a");
    expect(() => l.hit("inviteLookup", "a")).toThrow(
      expect.objectContaining({ code: "rate_limited", details: { retryAfter: 1 } }),
    );
    l.hit("inviteLookup", "b");
    l.hit("inviteAccept", "a");
    now = 1000;
    l.hit("inviteLookup", "a");
  });

  it("the idle sweep drops each window after its own bucket's length (review R6)", () => {
    let now = 0;
    const l = createLimiter(
      {
        ...limits,
        unsubscribeIp: { max: 1, windowMs: 60_000 },
        guestEmailAddress: { max: 1, windowMs: 86_400_000 },
      },
      () => now,
    );
    l.hit("unsubscribeIp", "a");
    l.hit("guestEmailAddress", "x");
    now = 2 * 60_000;
    l.hit("inviteLookup", "trigger");
    expect(l.size()).toBe(2); // the minute window is gone, the day window stays
    now = 3 * 60_000;
    expect(() => l.hit("guestEmailAddress", "x")).toThrow(
      expect.objectContaining({ code: "rate_limited" }),
    );
  });

  it("counts a cost greater than one", () => {
    const l = createLimiter(limits, () => 0);
    l.hit("mention", "a", 2);
    expect(() => l.hit("mention", "a", 2)).toThrow(
      expect.objectContaining({ code: "rate_limited" }),
    );
    l.hit("mention", "b", 3);
  });
});
describe("scaleRateLimits (OVERMARK_RATE_LIMIT_SCALE)", () => {
  it("multiplies every max and keeps every window", () => {
    const scaled = scaleRateLimits(DEFAULT_RATE_LIMITS, 1000);
    for (const [bucket, limit] of Object.entries(DEFAULT_RATE_LIMITS)) {
      const s = scaled[bucket as keyof typeof scaled];
      expect(s.max).toBe(limit.max * 1000);
      expect(s.windowMs).toBe(limit.windowMs);
    }
    expect(scaleRateLimits(DEFAULT_RATE_LIMITS, 1)).toEqual(DEFAULT_RATE_LIMITS);
  });

  it("caps widget sign-in at 30 per 10 minutes per address by default", () => {
    expect(DEFAULT_RATE_LIMITS.widgetConnectIp).toEqual({ max: 30, windowMs: 600_000 });
  });
});
