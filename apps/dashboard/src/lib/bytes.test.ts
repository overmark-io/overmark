import { describe, expect, it } from "vitest";
import { fileSize } from "./bytes";
import { clockTime } from "./time";

describe("fileSize", () => {
  it("bytes, then KB, MB, GB in steps of 1024", () => {
    expect(fileSize(1)).toBe("1 byte");
    expect(fileSize(812)).toBe("812 bytes");
    expect(fileSize(1024)).toBe("1 KB");
    expect(fileSize(217_088)).toBe("212 KB");
    expect(fileSize(3.4 * 1024 * 1024)).toBe("3.4 MB");
    expect(fileSize(312 * 1024 * 1024)).toBe("312 MB");
    expect(fileSize(1.25 * 1024 ** 3)).toMatch(/^1[.,]3 GB$/);
    expect(fileSize(-1)).toBe("");
  });
});

describe("clockTime", () => {
  it("hours, minutes and seconds, 24-hour; empty for a bad date", () => {
    expect(clockTime("2026-11-22T09:14:03.000Z")).toMatch(/^\d{2}:\d{2}:03$/);
    expect(clockTime("nope")).toBe("");
  });
});
