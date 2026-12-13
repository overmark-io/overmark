import { describe, expect, it } from "vitest";
import { secretKey, sign, signatureHeader } from "./sign";

// MCP and webhooks design §3.5: Standard Webhooks signatures.

const VECTOR = {
  secret: "whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw",
  id: "msg_p5jXN8AQM9LWM0D4loKWxJek",
  timestamp: 1614265330,
  body: '{"test": 2432232314}',
  signature: "v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=",
};

describe("webhook signatures", () => {
  it("match the Standard Webhooks test vector", () => {
    expect(sign(VECTOR.secret, VECTOR.id, VECTOR.timestamp, VECTOR.body)).toBe(VECTOR.signature);
  });

  it("decode the key from the base64 part after whsec_", () => {
    expect(secretKey(VECTOR.secret)).toEqual(
      Buffer.from("MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw", "base64"),
    );
    expect(secretKey("MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw")).toEqual(secretKey(VECTOR.secret));
  });

  it("send two signatures, current first, while a rotated-out secret is valid", () => {
    const other = "whsec_dGhpcyBpcyB0aGUgb3RoZXIgc2VjcmV0IGtleSE=";
    const header = signatureHeader(
      [other, VECTOR.secret],
      VECTOR.id,
      VECTOR.timestamp,
      VECTOR.body,
    );
    const parts = header.split(" ");
    expect(parts).toHaveLength(2);
    expect(parts[0]).toBe(sign(other, VECTOR.id, VECTOR.timestamp, VECTOR.body));
    expect(parts[1]).toBe(VECTOR.signature);
    expect(signatureHeader([VECTOR.secret], VECTOR.id, VECTOR.timestamp, VECTOR.body)).toBe(
      VECTOR.signature,
    );
  });

  it("sign the stored text byte for byte (no re-serialisation)", () => {
    const spaced = '{"test": 2432232314}';
    const compact = '{"test":2432232314}';
    expect(sign(VECTOR.secret, VECTOR.id, VECTOR.timestamp, compact)).not.toBe(
      sign(VECTOR.secret, VECTOR.id, VECTOR.timestamp, spaced),
    );
    const unicode = '{"text":"Ünïcødé ✓"}';
    expect(sign(VECTOR.secret, "m", 1, unicode)).toBe(sign(VECTOR.secret, "m", 1, unicode));
  });
});
