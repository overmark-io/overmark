import { describe, expect, it } from "vitest";
import { initials } from "./initials";

describe("initials", () => {
  it("takes the first letters of the first and last word", () => {
    expect(initials("Rita Reporter")).toBe("RR");
    expect(initials("  mo   van der moderator ")).toBe("MM");
    expect(initials("Gus")).toBe("G");
  });
  it("keeps whole code points and falls back to ?", () => {
    expect(initials("𝒜da Lovelace")).toBe("𝒜L");
    expect(initials("   ")).toBe("?");
    expect(initials("")).toBe("?");
  });
});
