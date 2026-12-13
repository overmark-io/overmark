import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InstanceInfo } from "@overmark/shared/types";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestApp, type TestApp } from "../test/harness";
import { waitFor } from "../test/helpers";
import { databaseReachable } from "../test-db";
import { CAPTURE_FROM, isOutboxMailer } from "./mailer";

// Dashboard design SA11: with OVERMARK_MAIL_CAPTURE_DIR the instance runs with email on, and
// the outbox worker writes each message to a file instead of sending it.

const reachable = await databaseReachable();

describe.skipIf(!reachable)("mail capture", () => {
  let t: TestApp;
  let dir: string;
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "overmark-mail-"));
    t = await createTestApp({
      env: { NODE_ENV: "development", OVERMARK_MAIL_CAPTURE_DIR: dir },
    });
  });
  afterAll(async () => {
    await t?.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("GET /instance reports email on", async () => {
    const res = await t.request("/api/v1/instance");
    expect(((await res.json()) as InstanceInfo).emailEnabled).toBe(true);
  });

  it("a sign-up writes one verify-email message with the link, as JSON", async () => {
    const res = await t.signUp("first@x.test");
    expect(res.status).toBe(200);
    const { mailer } = t;
    if (!isOutboxMailer(mailer)) throw new Error("expected the outbox mailer");
    const files = await waitFor(async () => {
      await mailer.outbox.tick();
      const list = readdirSync(dir).filter((f) => f.endsWith(".json"));
      return list.length > 0 ? list : null;
    });
    expect(files).toHaveLength(1);
    expect(files[0]).toMatch(/^\d{13}-[A-Za-z0-9_-]+\.json$/);
    const message = JSON.parse(readFileSync(join(dir, files[0] as string), "utf8")) as Record<
      string,
      string
    >;
    expect(Object.keys(message).sort()).toEqual(["html", "subject", "text", "to"]);
    expect(message.to).toBe("first@x.test");
    expect(message.text).toMatch(/http:\/\/localhost:3100\/api\/auth\/verify-email\?token=\S+/);
    expect(CAPTURE_FROM).toBe("overmark@localhost");
  });
});
