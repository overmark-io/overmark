import { describe, expect, it } from "vitest";
import {
  decryptSecret,
  encryptSecret,
  generateSecret,
  SecretUnreadableError,
  secretStart,
} from "./secrets";

const AUTH = "a".repeat(48);
const EP = "endpoint1";

describe("webhook secrets at rest", () => {
  it("round-trip, in the v1.<iv>.<tag>.<ct> format, with a fresh iv each time", () => {
    const secret = generateSecret();
    expect(secret).toMatch(/^whsec_[A-Za-z0-9+/]{43}=$/);
    expect(Buffer.from(secret.slice(6), "base64")).toHaveLength(32);
    const a = encryptSecret(AUTH, EP, secret);
    const b = encryptSecret(AUTH, EP, secret);
    expect(a).toMatch(/^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
    expect(a).not.toBe(b);
    expect(a).not.toContain(secret.slice(6, 20));
    expect(decryptSecret(AUTH, EP, a)).toBe(secret);
    expect(secretStart(secret)).toBe(secret.slice(0, 12));
  });

  it("fail with a typed error under another AUTH_SECRET", () => {
    const stored = encryptSecret(AUTH, EP, generateSecret());
    expect(() => decryptSecret("b".repeat(48), EP, stored)).toThrow(SecretUnreadableError);
  });

  it("fail with a typed error when the tag, ciphertext or format is changed", () => {
    const stored = encryptSecret(AUTH, EP, generateSecret());
    const [v, iv, tag, ct] = stored.split(".") as [string, string, string, string];
    const flip = (s: string) => `${s[0] === "A" ? "B" : "A"}${s.slice(1)}`;
    expect(() => decryptSecret(AUTH, EP, [v, iv, flip(tag), ct].join("."))).toThrow(
      SecretUnreadableError,
    );
    expect(() => decryptSecret(AUTH, EP, [v, iv, tag, flip(ct)].join("."))).toThrow(
      SecretUnreadableError,
    );
    expect(() => decryptSecret(AUTH, EP, ["v2", iv, tag, ct].join("."))).toThrow(
      SecretUnreadableError,
    );
    expect(() => decryptSecret(AUTH, EP, "garbage")).toThrow(SecretUnreadableError);
  });

  it("are bound to their endpoint: a ciphertext copied to another endpoint fails (review N5)", () => {
    const secret = generateSecret();
    const stored = encryptSecret(AUTH, EP, secret);
    expect(decryptSecret(AUTH, EP, stored)).toBe(secret);
    expect(() => decryptSecret(AUTH, "endpoint2", stored)).toThrow(SecretUnreadableError);
  });
});
