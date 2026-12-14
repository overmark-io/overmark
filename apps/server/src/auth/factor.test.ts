import { createHmac } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { cloudEnv } from "../test/cloud";
import {
  bindingCookie,
  createTestApp,
  jsonHeaders,
  type RecordingMailer,
  sessionCookie,
  TEST_PASSWORD,
  TEST_RATE_LIMITS,
  type TestApp,
} from "../test/harness";
import { databaseReachable } from "../test-db";

function totp(uri: string) {
  const secret = new URL(uri).searchParams.get("secret") ?? "";
  const bits = [...secret.replace(/=+$/, "")]
    .map((c) => "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567".indexOf(c).toString(2).padStart(5, "0"))
    .join("");
  const key = Buffer.from((bits.match(/.{8}/g) ?? []).map((b) => Number.parseInt(b, 2)));
  const step = Buffer.alloc(8);
  step.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000)));
  const digest = createHmac("sha1", key).update(step).digest();
  return String((digest.readUInt32BE(digest.readUInt8(19) & 15) & 0x7fffffff) % 1000000).padStart(
    6,
    "0",
  );
}
const reachable = await databaseReachable();
describe.skipIf(!reachable)("Cloud sign-up alerts", () => {
  it("queues one email for the configured admin when the instance hits the hourly cap", async () => {
    const t = await createTestApp({
      env: cloudEnv,
      email: true,
      rateLimits: { ...TEST_RATE_LIMITS, signupGlobalHour: { max: 1, windowMs: 3600000 } },
    });
    try {
      expect((await t.signUp("one@x.test")).status).toBe(200);
      for (const n of [2, 3]) expect((await t.signUp(`${n}@x.test`)).status).toBe(429);
      expect(
        (t.mailer as RecordingMailer).sent.filter((m) => m.template === "signup-alert"),
      ).toMatchObject([{ to: cloudEnv.INSTANCE_ADMIN_EMAIL }]);
    } finally {
      await t.close();
    }
  });
});
describe.skipIf(!reachable)("Cloud two-factor authentication", () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await createTestApp({ env: cloudEnv, email: true });
  });
  afterAll(() => t.close());
  const email = cloudEnv.INSTANCE_ADMIN_EMAIL,
    password = TEST_PASSWORD;
  const post = (path: string, body: unknown, cookie = "") =>
    t.request(`/api/auth/${path}`, {
      method: "POST",
      headers: jsonHeaders({ cookie }),
      body: JSON.stringify(body),
    });
  const me = (cookie: string) => t.request("/api/v1/me", { headers: { cookie } });
  const signup = async (address: string) => {
    const res = await t.signUp(address);
    const msg = (t.mailer as RecordingMailer).last(address, "verify-email");
    if (msg?.template !== "verify-email") throw new Error("No verification email");
    return sessionCookie(await t.confirmLink(msg.payload.url, bindingCookie(res)));
  };
  it("gates the actual admin before enrollment and on every subsequent password sign-in", async () => {
    const cookie = await signup(email);
    const stale = await t.signIn(email);
    expect((await me(cookie)).status).toBe(403);
    expect(
      (
        await t.request("/api/v1/instance/settings", {
          headers: { authorization: `Bearer ${stale.bearer}` },
        })
      ).status,
    ).toBe(403);
    const setup = await post("two-factor/enable", { password }, cookie);
    expect(setup.status).toBe(200);
    const { totpURI, backupCodes } = (await setup.json()) as {
      totpURI: string;
      backupCodes: string[];
    };
    expect(backupCodes.length).toBeGreaterThan(1);
    expect((await me(cookie)).status).toBe(403);
    const verified = await post("two-factor/verify-totp", { code: totp(totpURI) }, cookie);
    expect(verified.status).toBe(200);
    const active = sessionCookie(verified);
    expect((await me(active)).status).toBe(200);
    expect((await me(stale.cookie)).status).not.toBe(200);
    expect((await post("two-factor/disable", { password }, active)).status).toBe(403);
    expect((await post("two-factor/enable", { password }, stale.cookie)).status).not.toBe(200);
    const challenge = async () => {
      const login = await post("sign-in/email", { email, password });
      expect(await login.json()).toMatchObject({ twoFactorRedirect: true });
      const two = login.headers
        .getSetCookie()
        .find((c) => c.includes("two_factor="))
        ?.split(";")[0];
      if (!two) throw new Error("No challenge");
      expect((await me(two)).status).toBe(401);
      return two;
    };
    const first = await challenge();
    const signed = await post("two-factor/verify-totp", { code: totp(totpURI) }, first);
    expect((await me(sessionCookie(signed))).status).toBe(200);
    const backup = await post(
      "two-factor/verify-backup-code",
      { code: backupCodes[0] },
      await challenge(),
    );
    expect((await me(sessionCookie(backup))).status).toBe(200);
    expect(
      (await post("two-factor/verify-backup-code", { code: backupCodes[0] }, await challenge()))
        .status,
    ).not.toBe(200);
    await post("sign-in/magic-link", { email });
    const link = (t.mailer as RecordingMailer).last(email, "magic-link");
    if (link?.template !== "magic-link") throw new Error("No magic link");
    const result = await t.confirmLink(link.payload.url);
    expect(result.headers.getSetCookie().join()).not.toContain("session_token=");
  });
  it("does not require enrollment for another account", async () => {
    const cookie = await signup("other@x.test");
    expect((await me(cookie)).status).toBe(200);
    const setup = await post("two-factor/enable", { password }, cookie);
    const { totpURI } = (await setup.json()) as { totpURI: string };
    const confirmed = await post("two-factor/verify-totp", { code: totp(totpURI) }, cookie);
    const active = sessionCookie(confirmed);
    expect((await me(active)).status).toBe(200);
    expect((await post("two-factor/generate-backup-codes", { password }, active)).status).toBe(200);
    const disabled = await post("two-factor/disable", { password }, active);
    expect(disabled.status).toBe(200);
    expect((await me(sessionCookie(disabled))).status).toBe(200);
  });
});

describe.skipIf(!reachable)("self-host auth contract", () => {
  it("no new fields, enrollment endpoints, challenge or gate", async () => {
    const t = await createTestApp();
    try {
      const { cookie } = await t.user("person@x.test");
      const off = t.rebuild({ env: { OVERMARK_CLOUD: "false", OVERMARK_BILLING: "false" } });
      for (const path of [
        "/api/v1/instance",
        "/api/auth/get-session",
        "/api/v1/me",
        "/api/v1/instance/settings",
      ]) {
        const res = await t.request(path, { headers: { cookie } });
        const other = await off.request(path, { headers: { cookie } });
        expect(res.status).toBe(200);
        expect(other.status).toBe(200);
        const body = await res.text();
        expect(body).not.toContain("twoFactor");
        expect(await other.text()).toBe(body);
        if (path === "/api/v1/instance")
          expect(body).toBe(
            JSON.stringify({
              version: t.config.version,
              cloud: false,
              emailEnabled: false,
              signup: "invite",
              setupRequired: false,
            }),
          );
      }
      expect(
        (
          await t.request("/api/auth/two-factor/enable", {
            method: "POST",
            headers: jsonHeaders({ cookie }),
            body: "{}",
          })
        ).status,
      ).toBe(404);
    } finally {
      await t.close();
    }
  });
});
