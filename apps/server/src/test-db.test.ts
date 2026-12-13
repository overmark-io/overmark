import { describe, expect, it, vi } from "vitest";

// Database suites must fail, not skip, when TEST_DATABASE_URL names a server that is not there.

describe("databaseReachable", () => {
  it("throws when TEST_DATABASE_URL is set but unreachable", async () => {
    vi.resetModules();
    vi.stubEnv("TEST_DATABASE_URL", "postgres://nobody:nothing@127.0.0.1:1/none");
    try {
      const { databaseReachable } = await import("./test-db");
      await expect(databaseReachable()).rejects.toThrow(
        /TEST_DATABASE_URL is set but 127\.0\.0\.1:1/,
      );
    } finally {
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  });
});
