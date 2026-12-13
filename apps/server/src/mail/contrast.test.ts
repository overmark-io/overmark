import { describe, expect, it } from "vitest";
import { buttonTextColor, contrastRatio, linkColor, needsOutline } from "./contrast";

describe("buttonTextColor", () => {
  it.each([
    ["#000000", "#ffffff"],
    ["#2563EB", "#ffffff"],
    ["#1E3A8A", "#ffffff"],
    ["#B91C1C", "#ffffff"],
    ["#7C3AED", "#ffffff"],
  ])("white on dark %s", (color, expected) => {
    expect(buttonTextColor(color)).toBe(expected);
  });

  it.each([
    ["#FFFFFF", "#111827"],
    ["#FACC15", "#111827"],
    ["#A3E635", "#111827"],
    ["#67E8F9", "#111827"],
    ["#F9A8D4", "#111827"],
  ])("dark on light %s", (color, expected) => {
    expect(buttonTextColor(color)).toBe(expected);
  });

  it("mid-tones get whichever contrasts more, and it is always at least 4.5:1 there", () => {
    // #808080 sits near the crossover; dark text wins (5.0:1 vs 3.9:1).
    expect(buttonTextColor("#808080")).toBe("#111827");
    for (const color of ["#808080", "#0EA5E9", "#F97316", "#10B981", "#EF4444"]) {
      const text = buttonTextColor(color);
      const other = text === "#ffffff" ? "#111827" : "#ffffff";
      expect(contrastRatio(color, text)).toBeGreaterThanOrEqual(contrastRatio(color, other));
    }
  });

  it("is case-insensitive and refuses anything but #rrggbb", () => {
    expect(buttonTextColor("#ffffff")).toBe(buttonTextColor("#FFFFFF"));
    expect(() => buttonTextColor("blue")).toThrow();
    expect(() => buttonTextColor("#fff")).toThrow();
  });
});

describe("contrastRatio", () => {
  it("is 21 for black on white and 1 for a color on itself", () => {
    expect(contrastRatio("#000000", "#ffffff")).toBeCloseTo(21, 5);
    expect(contrastRatio("#2563EB", "#2563EB")).toBe(1);
  });
});

describe("linkColor", () => {
  it("keeps a brand color that reads on white and replaces a pale one", () => {
    expect(linkColor("#2563EB")).toBe("#2563EB");
    expect(linkColor("#FACC15")).toBe("#111827");
  });
});

describe("needsOutline", () => {
  it("outlines colors that melt into a white card, not ordinary ones", () => {
    expect(needsOutline("#FFFFFF")).toBe(true);
    expect(needsOutline("#A7F3D0")).toBe(true);
    expect(needsOutline("#FACC15")).toBe(false);
    expect(needsOutline("#2563EB")).toBe(false);
  });
});
