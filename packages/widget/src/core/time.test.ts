import { describe, expect, it } from "vitest";
import { relativeTime } from "./time";

describe("relativeTime", () => {
  const now = Date.UTC(2026, 10, 16, 12, 0, 0);
  it.each([
    [now - 5_000, "now"],
    [now - 5 * 60_000, "5 min"],
    [now - 2 * 3600_000, "2 h"],
    [now - 3 * 86_400_000, "3 d"],
  ])("%s → %s", (t, text) => {
    expect(relativeTime(new Date(t).toISOString(), now)).toBe(text);
  });
  it("older dates show day and month, and the year when it differs", () => {
    expect(relativeTime(new Date(Date.UTC(2026, 10, 2, 12)).toISOString(), now)).toBe("2 Nov");
    expect(relativeTime(new Date(Date.UTC(2025, 0, 2, 12)).toISOString(), now)).toBe("2 Jan 2025");
    expect(relativeTime("not a date", now)).toBe("");
  });
});
