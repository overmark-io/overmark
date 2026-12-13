import { describe, expect, it } from "vitest";
import { multiLine, singleLine } from "./text";

// Comments design §2.6, part A test 3.

const one = singleLine(20);
const multi = multiLine(20);

const BAD_EVERYWHERE: [string, string][] = [
  ["NUL", "a\u0000b"],
  ["BEL", "a\u0007b"],
  ["ESC", "a\u001bb"],
  ["DEL", "a\u007fb"],
  ["C1 control", "a\u0085b"],
  ["vertical tab", "a\u000bb"],
  ["form feed", "a\u000cb"],
  ["lone high surrogate", "a\ud800b"],
  ["lone low surrogate", "a\udc00b"],
  ["LRE", "a\u202ab"],
  ["RLO", "a\u202eb"],
  ["LRI", "a\u2066b"],
  ["PDI", "a\u2069b"],
];

describe("singleLine", () => {
  it("trims and accepts plain text, emoji and non-Latin scripts", () => {
    expect(one.parse("  hello  ")).toBe("hello");
    expect(one.parse("Grüße 👋 你好")).toBe("Grüße 👋 你好");
  });

  it.each(BAD_EVERYWHERE)("refuses %s", (_, value) => {
    expect(one.safeParse(value).success).toBe(false);
  });

  it.each([
    ["\\n", "a\nb"],
    ["\\r", "a\rb"],
    ["\\t", "a\tb"],
  ])("refuses %s inside", (_, value) => {
    expect(one.safeParse(value).success).toBe(false);
  });

  it("enforces 1–max after trimming", () => {
    expect(one.safeParse("   ").success).toBe(false);
    expect(one.safeParse("x".repeat(20)).success).toBe(true);
    expect(one.safeParse("x".repeat(21)).success).toBe(false);
  });
});

describe("multiLine", () => {
  it("normalises CRLF and CR to LF, then trims", () => {
    expect(multi.parse("a\r\nb\rc\n")).toBe("a\nb\nc");
  });

  it("allows \\n and \\t", () => {
    expect(multi.parse("a\n\tb")).toBe("a\n\tb");
  });

  it.each(BAD_EVERYWHERE)("refuses %s", (_, value) => {
    expect(multi.safeParse(value).success).toBe(false);
  });

  it("counts the length after normalisation", () => {
    expect(multi.safeParse(`${"x".repeat(10)}\r\n${"y".repeat(9)}`).success).toBe(true);
    expect(multi.safeParse("x".repeat(21)).success).toBe(false);
    expect(multi.safeParse("\r\n\n ").success).toBe(false);
  });
});

describe("visible text and line separators (review L6)", () => {
  it.each([
    ["zero-width space", "\u200B"],
    ["zero-width joiner and BOM", "\u200D\uFEFF"],
    ["no-break and ideographic spaces", "\u00A0\u3000"],
    ["soft hyphen", "\u00AD"],
  ])("refuses text with nothing visible: %s", (_, value) => {
    expect(one.safeParse(value).success).toBe(false);
    expect(multi.safeParse(value).success).toBe(false);
  });

  it("refuses U+2028 and U+2029 in single-line text only", () => {
    expect(one.safeParse("a\u2028b").success).toBe(false);
    expect(one.safeParse("a\u2029b").success).toBe(false);
    expect(multi.safeParse("a\u2028b").success).toBe(true);
  });

  it("accepts visible text that also holds invisible characters", () => {
    expect(one.parse("Ana\u200B")).toBe("Ana\u200B");
    expect(one.parse("👍🏽")).toBe("👍🏽");
    expect(multi.parse("a\n\u200Bb")).toBe("a\n\u200Bb");
  });
});
