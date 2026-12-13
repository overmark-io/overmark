import { describe, expect, it } from "vitest";
import { safeHref, splitLinks } from "./links";

// Widget design §9: only http(s) URLs without credentials become links.

describe("links", () => {
  it("accepts http and https", () => {
    expect(safeHref("https://example.com/a?b=1")).toBe("https://example.com/a?b=1");
    expect(safeHref("http://example.com")).toBe("http://example.com/");
  });

  it.each([
    "javascript:alert(1)",
    "data:text/html,<b>",
    "https://user:pass@example.com/",
    "https://user@example.com/",
    "ftp://example.com/",
    "not a url",
    "vbscript:x",
  ])("refuses %s", (value) => {
    expect(safeHref(value)).toBeNull();
  });

  it("splits text into text and links, trailing punctuation outside", () => {
    expect(splitLinks("See https://a.test/x. And (https://b.test/y) too")).toEqual([
      { text: "See " },
      { text: "https://a.test/x", href: "https://a.test/x" },
      { text: ". And (" },
      { text: "https://b.test/y", href: "https://b.test/y" },
      { text: ") too" },
    ]);
  });

  it("keeps a refused candidate as text", () => {
    expect(splitLinks("go https://u:p@a.test/ now")).toEqual([
      { text: "go https://u:p@a.test/ now" },
    ]);
    expect(splitLinks('<a href="javascript:x">')).toEqual([{ text: '<a href="javascript:x">' }]);
  });
});
