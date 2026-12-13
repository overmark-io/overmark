import { multiLine, singleLine } from "@overmark/shared";
import { describe, expect, it } from "vitest";
import { cleanMultiLine, cleanSingleLine } from "./text";

// Widget design §3.1: the zod-free text rules accept exactly what the shared schemas accept.

const CORPUS = [
  "plain",
  "  padded  ",
  "tab\there",
  "line\nbreak",
  "crlf\r\nand\rcr",
  "nul\u0000byte",
  "bell\u0007",
  "del\u007f",
  "bidi \u202Eevil\u202C",
  "isolate \u2066x\u2069",
  "\u200B\u200C\u200D",
  "\u200Bvisible",
  "lone \uD800 high",
  "lone \uDC00 low",
  "pair 😀 ok",
  "sep\u2028line",
  "para\u2029graph",
  "\u00A0\u2003",
  "",
  "   ",
  "😀".repeat(60),
  "a".repeat(200),
  "Ünïcödé",
  "<img src=x onerror=1>",
];

describe("cleanSingleLine", () => {
  it.each(CORPUS)("output for %j passes singleLine(80) (or is null)", (input) => {
    const out = cleanSingleLine(input, 80);
    if (out !== null) {
      const parsed = singleLine(80).safeParse(out);
      expect(parsed.success, JSON.stringify(out)).toBe(true);
      expect(parsed.data).toBe(out);
    }
  });

  it("keeps what is valid, cleans the rest", () => {
    expect(cleanSingleLine("  Anna  ", 80)).toBe("Anna");
    expect(cleanSingleLine("a\nb", 80)).toBe("a b");
    expect(cleanSingleLine("x\u202Ey", 80)).toBe("xy");
    expect(cleanSingleLine("\u200B", 80)).toBeNull();
    expect(cleanSingleLine("   ", 80)).toBeNull();
    expect(cleanSingleLine("😀😀", 3)).toBe("😀");
  });
});

describe("cleanMultiLine", () => {
  it.each(CORPUS)("output for %j passes multiLine(100) (or is null)", (input) => {
    const out = cleanMultiLine(input, 100);
    if (out !== null) {
      const parsed = multiLine(100).safeParse(out);
      expect(parsed.success, JSON.stringify(out)).toBe(true);
      expect(parsed.data).toBe(out);
    }
  });

  it("keeps line breaks and tabs", () => {
    expect(cleanMultiLine("a\r\nb\tc", 100)).toBe("a\nb\tc");
    expect(cleanMultiLine("x\u2028y", 100)).toBe("x\ny");
  });
});
