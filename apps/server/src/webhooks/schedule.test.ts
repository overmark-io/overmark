import { WEBHOOK_LIMITS } from "@overmark/shared/limits";
import { describe, expect, it } from "vitest";
import { backoffSeconds, isFinalAttempt, retryDelaySeconds, shouldAutoDisable } from "./schedule";

describe("webhook retry schedule", () => {
  it("backs off per attempt as the design says, about 28 h over 8 attempts", () => {
    expect([1, 2, 3, 4, 5, 6, 7].map(backoffSeconds)).toEqual([
      5, 300, 1800, 7200, 18_000, 36_000, 36_000,
    ]);
    expect(backoffSeconds(9)).toBe(36_000);
    const total = WEBHOOK_LIMITS.backoffSeconds.reduce((a, b) => a + b, 0);
    expect(total / 3600).toBeCloseTo(27.58, 1);
    expect(isFinalAttempt(7)).toBe(false);
    expect(isFinalAttempt(8)).toBe(true);
  });

  it("honours Retry-After on 429 and 503 when longer, capped at one hour", () => {
    expect(retryDelaySeconds(1, 429, 120)).toBe(120);
    expect(retryDelaySeconds(1, 503, 2)).toBe(5);
    expect(retryDelaySeconds(1, 429, 99_999)).toBe(3600);
    expect(retryDelaySeconds(1, 500, 120)).toBe(5);
    expect(retryDelaySeconds(5, 429, 120)).toBe(18_000);
  });

  it("auto-disables at 72 h and 10 failures, not before", () => {
    const now = new Date("2026-11-27T12:00:00Z");
    const back = (ms: number) => new Date(now.getTime() - ms);
    const h = 3_600_000;
    expect(shouldAutoDisable(back(72 * h), 10, now)).toBe(true);
    expect(shouldAutoDisable(back(72 * h - 60_000), 10, now)).toBe(false);
    expect(shouldAutoDisable(back(72 * h), 9, now)).toBe(false);
    expect(shouldAutoDisable(back(200 * h), 9, now)).toBe(false);
    expect(shouldAutoDisable(null, 100, now)).toBe(false);
  });
});
