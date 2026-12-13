import * as crypto from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  createUnsubscribeToken,
  MAX_TOKEN_LENGTH,
  maskEmail,
  verifyUnsubscribeToken,
} from "./unsubscribe";

vi.mock("node:crypto", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:crypto")>();
  return { ...real, timingSafeEqual: vi.fn(real.timingSafeEqual) };
});

const SECRET = "s".repeat(48);

describe("unsubscribe tokens", () => {
  it("round-trip users and guests", () => {
    for (const subject of [
      { type: "user" as const, id: "u_1" },
      { type: "guest" as const, id: "g-2" },
    ]) {
      const token = createUnsubscribeToken(SECRET, subject);
      expect(token).toMatch(/^ou1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
      expect(token.length).toBeLessThanOrEqual(MAX_TOKEN_LENGTH);
      expect(verifyUnsubscribeToken(SECRET, token)).toEqual(subject);
    }
  });

  it("refuse a tampered payload, signature or prefix, another secret and junk", () => {
    const token = createUnsubscribeToken(SECRET, { type: "user", id: "u_1" });
    const [prefix, payload, signature] = token.split(".") as [string, string, string];
    const other = Buffer.from(JSON.stringify({ t: "user", i: "u_2" })).toString("base64url");
    expect(verifyUnsubscribeToken(SECRET, `${prefix}.${other}.${signature}`)).toBeNull();
    const flipped = `${signature.slice(0, -1)}${signature.endsWith("A") ? "B" : "A"}`;
    expect(verifyUnsubscribeToken(SECRET, `${prefix}.${payload}.${flipped}`)).toBeNull();
    expect(verifyUnsubscribeToken(SECRET, `ou2.${payload}.${signature}`)).toBeNull();
    expect(verifyUnsubscribeToken("t".repeat(48), token)).toBeNull();
    expect(verifyUnsubscribeToken(SECRET, `${token}${"a".repeat(MAX_TOKEN_LENGTH)}`)).toBeNull();
    for (const junk of ["", "ou1", "ou1..", `${token}.x`, null, undefined]) {
      expect(verifyUnsubscribeToken(SECRET, junk)).toBeNull();
    }
  });

  it("refuse a well-signed payload that is not a person", () => {
    const forge = (body: unknown) => {
      const payload = Buffer.from(JSON.stringify(body)).toString("base64url");
      const key = crypto.createHmac("sha256", SECRET).update("overmark:unsubscribe:v1").digest();
      const sig = crypto.createHmac("sha256", key).update(`ou1.${payload}`).digest("base64url");
      return `ou1.${payload}.${sig}`;
    };
    expect(verifyUnsubscribeToken(SECRET, forge({ t: "user", i: "u_1" }))).toEqual({
      type: "user",
      id: "u_1",
    });
    expect(verifyUnsubscribeToken(SECRET, forge({ t: "api_key", i: "k" }))).toBeNull();
    expect(verifyUnsubscribeToken(SECRET, forge({ t: "user", i: "a b" }))).toBeNull();
  });

  it("compare the signature in constant time", () => {
    const spy = vi.mocked(crypto.timingSafeEqual);
    spy.mockClear();
    verifyUnsubscribeToken(SECRET, createUnsubscribeToken(SECRET, { type: "user", id: "u" }));
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it("mask addresses", () => {
    expect(maskEmail("ada@example.com")).toBe("a•••@example.com");
    expect(maskEmail("x")).toBe("•••");
  });
});
