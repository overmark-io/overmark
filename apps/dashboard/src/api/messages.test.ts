import { ERROR_CODES } from "@overmark/shared";
import { describe, expect, it } from "vitest";
import { ApiFailure } from "./client";
import { API_MESSAGES, GENERIC_TEXT, messageFor, NETWORK_TEXT } from "./messages";

// Dashboard design §4.2: every code has the dashboard's own text; the server's message is never
// shown.

describe("error texts", () => {
  it("every API error code has a text", () => {
    for (const code of Object.keys(ERROR_CODES)) {
      const text = API_MESSAGES[code as keyof typeof API_MESSAGES];
      expect(text, code).toBeTruthy();
      const out = messageFor(new ApiFailure({ status: 400, code }));
      expect(out.length).toBeGreaterThan(5);
    }
  });

  it("texts per the table", () => {
    const f = (status: number, code: string, extra = {}) =>
      messageFor(new ApiFailure({ status, code, ...extra }));
    expect(f(401, "INVALID_EMAIL_OR_PASSWORD")).toBe("Email or password is wrong.");
    expect(f(403, "EMAIL_NOT_VERIFIED")).toBe(
      "Confirm your email address first. We sent you a new link.",
    );
    expect(f(403, "SIGNUP_CLOSED")).toBe("Sign-up on this instance is by invitation only.");
    expect(f(429, "rate_limited", { retryAfter: 12 })).toBe(
      "Too many requests. Try again in 12 s.",
    );
    expect(f(503, "busy")).toBe(NETWORK_TEXT);
    expect(f(0, "network")).toBe(NETWORK_TEXT);
    expect(f(418, "SOMETHING_NEW")).toBe(GENERIC_TEXT);
    expect(f(502, "bad_gateway")).toBe(NETWORK_TEXT);
    expect(messageFor(new Error("server said <b>hi</b>"))).toBe(GENERIC_TEXT);
  });
});
