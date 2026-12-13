import { describe, expect, it } from "vitest";
import { MAX_IN, redact } from "./redact";

// Screenshots design §6.4: one case per rule, and near misses that must stay.

describe("redaction", () => {
  it.each([
    ["https://shop.test/a#access_token=abc", "https://shop.test/a"],
    [
      "GET https://x.test/p?q=1&token=abc123&b=2 failed",
      "GET https://x.test/p?q=1&token=[redacted]&b=2 failed",
    ],
    ["/reset?code=9911&next=/home", "/reset?code=[redacted]&next=/home"],
    [
      "?api_key=k&apikey=k2&sid=s&otp=1&sig=x",
      "?api_key=[redacted]&apikey=[redacted]&sid=[redacted]&otp=[redacted]&sig=[redacted]",
    ],
    ["?password=hunter2", "?password=[redacted]"],
    ["Authorization: Bearer abc.def-ghi", "Authorization: Bearer [redacted]"],
    ["Basic dXNlcjpwYXNz", "Basic [redacted]"],
    ["token eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig_part", "token [jwt]"],
    ["omg_abcdefghijklmnop and omw_xyz", "[redacted] and [redacted]"],
    ["sk_live_1234567890 sk_test_abc", "[redacted] [redacted]"],
    ["ghp_abcdef123456 gho_zzz", "[redacted] [redacted]"],
    ["xoxb-123-456-abc", "[redacted]"],
    ["AKIAIOSFODNN7EXAMPLE", "[redacted]"],
    ["hash 0123456789abcdef0123456789abcdef!", "hash [redacted]!"],
    ["b64 QWxhZGRpbjpvcGVuIHNlc2FtZQ9876543210abcdefgh==", "b64 [redacted]"],
    ["mail ada@example.com now", "mail [email] now"],
  ])("%s", (input, out) => {
    expect(redact(input)).toBe(out);
  });

  it.each([
    "pk_live_51HqLyjExample (publishable keys are public)",
    "short hex deadbeef1234",
    "TypeError: Cannot read properties of undefined (reading 'map')",
    "https://shop.test/products/very-long-product-name-with-many-words-in-the-slug",
    "?q=coffee&page=2&sort=price",
    "?keyword=beans",
    "a_very_long_identifier_name_that_is_only_lowercase_letters",
    "Failed to load img: https://cdn.test/images/2026/11/hero-banner-large.webp",
    "Error code: 500",
    "author: Ada, status: open",
    "keyboard: ready, monkey=3, keys: 4",
    "{retries: 3, timeout: 500}",
    "Authorization: Bearer [redacted]",
  ])("keeps %s", (input) => {
    expect(redact(input)).toBe(input);
  });

  // Owner decision 2026-11-22 (review R9): values of secret-looking names in plain text and in
  // printed objects, wherever they stand.
  it.each([
    ["POST /login password=hunter2-secret&user=ada", "POST /login password=[redacted]&user=ada"],
    ["login failed: password: hunter2", "login failed: password: [redacted]"],
    ['{password: "hunter2-secret", user: "ada"}', '{password: [redacted], user: "ada"}'],
    ['{"token": "abc123short"}', '{"token": [redacted]}'],
    [
      "apiKey=k-991 api_key: k2 api-key = k3",
      "apiKey=[redacted] api_key: [redacted] api-key = [redacted]",
    ],
    ["secret='s3' passwd=a pwd=b", "secret=[redacted] passwd=[redacted] pwd=[redacted]"],
    ["Cookie: sid=abc; theme=dark", "Cookie: [redacted]; theme=dark"],
    [
      "set-cookie=x session_id=42 sessionId: 43",
      "set-cookie=[redacted] session_id=[redacted] sessionId: [redacted]",
    ],
    ["auth=xyz authToken=1 x-auth: 2", "auth=[redacted] authToken=[redacted] x-auth: [redacted]"],
    [
      "key=abc, sid: 9, jwt=j, otp=1",
      "key=[redacted], sid: [redacted], jwt=[redacted], otp=[redacted]",
    ],
    ["client_secret=abc&next=/", "client_secret=[redacted]&next=/"],
    ["access_token: tok private_key=pk", "access_token: [redacted] private_key=[redacted]"],
  ])("%s", (input, out) => {
    expect(redact(input)).toBe(out);
  });

  it("looks at the first MAX_IN characters only", () => {
    const long = `${"a ".repeat(MAX_IN)}password=hunter2`;
    expect(redact(long)).toHaveLength(MAX_IN);
    expect(redact(long)).not.toContain("hunter2");
  });

  // Review R8: an unbroken run of word characters took 4.7 s at 100 000 characters.
  it.each([
    ["one run of word characters", "a".repeat(100_000)],
    ["base64url", "Ab9_".repeat(25_000)],
    ["dots and at signs", `${"a.".repeat(50_000)}@`],
    ["many names", "k=".repeat(50_000)],
    ["quotes", '"'.repeat(100_000)],
    ["a URL with no end", `https://x.test/${"a".repeat(100_000)}`],
    ["a JWT head", `eyJ${"a".repeat(100_000)}`],
  ])("100 000 characters (%s) take well under 50 ms", (_, input) => {
    redact(input.slice(0, 100));
    const t = performance.now();
    redact(input);
    expect(performance.now() - t).toBeLessThan(50);
  });

  it("each rule is linear in its input even without the cut (no quadratic backtracking)", async () => {
    // 2 000 vs 20 000 characters: linear grows ~10×, quadratic ~100×.
    const mod = await import("./redact");
    const time = (s: string) => {
      const t = performance.now();
      for (let i = 0; i < 20; i++) mod.redactAll(s);
      return performance.now() - t;
    };
    for (const unit of ["a", "a.", "Ab9_", "k=", "x@"]) {
      const small = unit.repeat(2000 / unit.length);
      const big = unit.repeat(20_000 / unit.length);
      time(small);
      const ratio = time(big) / Math.max(time(small), 0.5);
      expect([unit, ratio < 40]).toEqual([unit, true]);
    }
  });
});
