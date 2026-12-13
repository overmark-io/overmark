import { describe, expect, it } from "vitest";
import { compactTime } from "./time";

// Review S2: list rows show a compact relative time.
describe("compactTime", () => {
  const now = Date.parse("2026-12-08T12:00:00Z");
  const ago = (s: number) => new Date(now - s * 1000).toISOString();
  it.each([
    [10, "now"],
    [60, "1m"],
    [4 * 60, "4m"],
    [3 * 3600 + 59 * 60, "3h"],
    [2 * 86400, "2d"],
    [15 * 86400, "2w"],
    [70 * 86400, "2mo"],
    [400 * 86400, "1y"],
  ])("%i s ago → %s", (s, want) => {
    expect(compactTime(ago(s), now)).toBe(want);
  });
  it("is empty for a bad date", () => {
    expect(compactTime("nope", now)).toBe("");
  });
});
