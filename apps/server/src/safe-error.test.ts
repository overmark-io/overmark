import { DrizzleQueryError } from "drizzle-orm/errors";
import { describe, expect, it } from "vitest";
import { safeError } from "./safe-error";

describe("safeError", () => {
  it("keeps only the database's code and message of a failed Drizzle query", () => {
    const cause = Object.assign(new Error('invalid byte sequence for encoding "UTF8": 0x00'), {
      code: "22021",
    });
    const error = new DrizzleQueryError(
      'insert into "email_outbox" ("payload") values ($1)',
      ['{"url":"https://x.test/api/auth/reset-password/secret-token"}'],
      cause,
    );
    const safe = safeError(error);
    expect(safe).toEqual({
      type: "query",
      code: "22021",
      message: 'invalid byte sequence for encoding "UTF8": 0x00',
    });
    expect(JSON.stringify(safe)).not.toContain("secret-token");
    expect(JSON.stringify(safe)).not.toContain("email_outbox");
  });

  it("keeps an ordinary error's name, message, code and stack", () => {
    const error = Object.assign(new TypeError("boom"), { code: "E_BOOM" });
    expect(safeError(error)).toMatchObject({ type: "TypeError", message: "boom", code: "E_BOOM" });
    expect(safeError(error).stack).toContain("boom");
  });
});
