import { describe, expect, it } from "vitest";
import { generateToken, hashToken } from "./tokens";

describe("tokens", () => {
  it("are prefixed, 256-bit, unique and hashed as SHA-256 hex", () => {
    const a = generateToken("omi_");
    const b = generateToken("omg_");
    expect(a).toMatch(/^omi_[A-Za-z0-9_-]{43}$/);
    expect(b).toMatch(/^omg_[A-Za-z0-9_-]{43}$/);
    expect(a).not.toBe(generateToken("omi_"));
    expect(hashToken(a)).toMatch(/^[0-9a-f]{64}$/);
    expect(hashToken(a)).toBe(hashToken(a));
    expect(hashToken(a)).not.toContain(a.slice(4));
  });
});
