import { describe, expect, it } from "vitest";
import { BAD_KEYS } from "../test/storage";
import { assertKey, KEY_PATTERN, logoKey, screenshotKey } from "./keys";
import { StorageKeyError } from "./types";

describe("storage keys", () => {
  it("are screenshots/<org>/<project>/<attachment>.<ext>", () => {
    expect(screenshotKey("org1", "proj_1", "att-1", "image/webp")).toBe(
      "screenshots/org1/proj_1/att-1.webp",
    );
    expect(screenshotKey("o", "p", "a", "image/png")).toMatch(/\.png$/);
    expect(screenshotKey("o", "p", "a", "image/jpeg")).toMatch(/\.jpg$/);
    expect(KEY_PATTERN.test("screenshots/o/p/a.webp")).toBe(true);
  });

  it("refuse anything else, traversal included", () => {
    for (const key of BAD_KEYS) expect(() => assertKey(key), key).toThrow(StorageKeyError);
    expect(() => screenshotKey("..", "p", "a", "image/png")).toThrow(StorageKeyError);
    expect(() => screenshotKey("o", "p/../q", "a", "image/png")).toThrow(StorageKeyError);
  });

  it("include logos/<org>/<logo>.<ext> (notifications design §6.1)", () => {
    expect(logoKey("org1", "logo_1", "image/png")).toBe("logos/org1/logo_1.png");
    expect(logoKey("o", "l", "image/jpeg")).toBe("logos/o/l.jpg");
    expect(logoKey("o", "l", "image/webp")).toBe("logos/o/l.webp");
    expect(() => assertKey("logos/o/l.png")).not.toThrow();
    for (const key of [
      "logos/../x.png",
      "logos/a/b/c.png",
      "logos/o/l.svg",
      "logos/o.png",
      "logos/o/../l.png",
      "/logos/o/l.png",
    ]) {
      expect(() => assertKey(key), key).toThrow(StorageKeyError);
    }
    expect(() => logoKey("..", "l", "image/png")).toThrow(StorageKeyError);
  });

  it("accept the probe key", () => {
    expect(() => assertKey(`.overmark-probe/${"a".repeat(32)}`)).not.toThrow();
  });
});
