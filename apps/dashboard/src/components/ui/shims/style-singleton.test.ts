// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { stylesheetSingleton } from "./style-singleton";

// Restyle design §2.3: the shim installs the CSS once through a constructable stylesheet and
// removes it with the last user, never through a <style> element.

describe("style-singleton shim", () => {
  it("adds once, removes with the last user, and writes no <style> element", () => {
    const sheet = stylesheetSingleton();
    const before = document.adoptedStyleSheets.length;
    sheet.add("body{overflow:hidden}");
    expect(document.adoptedStyleSheets.length).toBe(before + 1);
    sheet.add("body{overflow:hidden}");
    expect(document.adoptedStyleSheets.length).toBe(before + 1);
    sheet.remove();
    expect(document.adoptedStyleSheets.length).toBe(before + 1);
    sheet.remove();
    expect(document.adoptedStyleSheets.length).toBe(before);
    expect(document.querySelectorAll("style").length).toBe(0);
  });
});
