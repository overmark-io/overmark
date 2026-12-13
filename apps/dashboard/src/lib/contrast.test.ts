import { describe, expect, it } from "vitest";
import { buttonTextColor as serverButtonText } from "../../../server/src/mail/contrast";
import { buttonTextColor, safeColor } from "./contrast";

describe("contrast port (dashboard design §5.3)", () => {
  it("equals the server's buttonTextColor for 50 colours", () => {
    let seed = 7;
    const next = () => {
      seed = (seed * 1103515245 + 12345) % 2 ** 31;
      return seed;
    };
    for (let i = 0; i < 50; i++) {
      const hex = `#${(next() % 0xffffff).toString(16).padStart(6, "0")}`;
      expect(buttonTextColor(hex), hex).toBe(serverButtonText(hex));
    }
  });

  it("only #RRGGBB passes as a colour for a style prop", () => {
    expect(safeColor("#2563EB")).toBe("#2563EB");
    for (const bad of [
      "red",
      "#fff",
      "#2563EBzz",
      "url(x)",
      "#2563EB;background:url(x)",
      null,
      3,
    ]) {
      expect(safeColor(bad)).toBeNull();
    }
  });
});
