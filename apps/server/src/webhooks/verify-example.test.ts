import { describe, expect, it } from "vitest";
import { generateSecret } from "./secrets";
import { signatureHeader } from "./sign";
import { verifyWebhook } from "./verify-example";

// The docs' verify function against what the worker signs.

const now = 1_800_000_000;
const body = JSON.stringify({ type: "comment.created", data: { text: "Ünïcødé" } });

const headersFor = (secrets: string[], ts = now, id = "msg_abc") => ({
  "webhook-id": id,
  "webhook-timestamp": String(ts),
  "webhook-signature": signatureHeader(secrets, id, ts, body),
});

describe("the documented verify function", () => {
  const secret = generateSecret();

  it("accepts our signature", () => {
    expect(verifyWebhook(secret, headersFor([secret]), body, now)).toBe(true);
  });

  it("rejects a changed body", () => {
    expect(verifyWebhook(secret, headersFor([secret]), `${body} `, now)).toBe(false);
  });

  it("rejects a timestamp more than 5 minutes off, either way", () => {
    expect(verifyWebhook(secret, headersFor([secret], now - 301), body, now)).toBe(false);
    expect(verifyWebhook(secret, headersFor([secret], now + 301), body, now)).toBe(false);
    expect(verifyWebhook(secret, headersFor([secret], now - 300), body, now)).toBe(true);
  });

  it("rejects a timestamp that is not a number, even when it is what was signed (review N1)", () => {
    for (const bad of ["abc", "", "1e999", " "]) {
      const id = "msg_abc";
      const headers = {
        "webhook-id": id,
        "webhook-timestamp": bad,
        // Signed over the bad timestamp exactly as sent.
        "webhook-signature": signatureHeader([secret], id, bad as unknown as number, body),
      };
      expect(verifyWebhook(secret, headers, body, now), bad).toBe(false);
    }
  });

  it("accepts either secret during rotation, and the old one stops when it is no longer sent", () => {
    const old = generateSecret();
    const fresh = generateSecret();
    const during = headersFor([fresh, old]);
    expect(verifyWebhook(old, during, body, now)).toBe(true);
    expect(verifyWebhook(fresh, during, body, now)).toBe(true);
    const after = headersFor([fresh]);
    expect(verifyWebhook(old, after, body, now)).toBe(false);
  });
});
