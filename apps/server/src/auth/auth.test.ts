import { Writable } from "node:stream";
import { schema } from "@overmark/db";
import { apiErrorSchema } from "@overmark/shared";
import { eq } from "drizzle-orm";
import { pino } from "pino";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ALWAYS_ALLOWED, EMAIL_ONLY } from "../http/auth-routes";
import { getAdminId } from "../services/instance";
import { cloudEnv } from "../test/cloud";
import {
  bindingCookie,
  createTestApp,
  jsonHeaders,
  type RecordingMailer,
  sessionCookie,
  TEST_PASSWORD,
  type TestApp,
} from "../test/harness";
import { waitFor } from "../test/helpers";
import { databaseReachable } from "../test-db";

const reachable = await databaseReachable();

/** Concrete request path for an allowlist entry or endpoint path. */
const concrete = (path: string) => path.replace(/:[a-zA-Z]+/g, "x");

describe.skipIf(!reachable)("Better Auth mount", () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(() => t?.close());

  it("answers /api/auth/ok", async () => {
    const res = await t.request("/api/auth/ok");
    expect(res.status).toBe(200);
  });

  it("answers our 404 for every endpoint outside the allowlist", async () => {
    const allowed = new Set<string>([...ALWAYS_ALLOWED, ...EMAIL_ONLY]);
    const blocked = Object.values(t.auth.api)
      .map((endpoint) => (endpoint as { path?: string }).path)
      .filter((path): path is string => typeof path === "string" && !allowed.has(path));
    // Sanity: the organization and API-key plugins are among them.
    expect(blocked).toContain("/organization/create");
    expect(blocked).toContain("/api-key/create");
    expect(blocked).toContain("/delete-user");
    for (const path of blocked) {
      for (const method of ["GET", "POST"]) {
        const res = await t.request(`/api/auth${concrete(path)}`, {
          method,
          headers: jsonHeaders(),
          body: method === "POST" ? "{}" : undefined,
        });
        expect(res.status, `${method} ${path}`).toBe(404);
        expect(apiErrorSchema.parse(await res.json()).error.code).toBe("not_found");
      }
    }
  });

  it("answers 404 email_disabled for the email-only paths without SMTP", async () => {
    for (const path of EMAIL_ONLY) {
      const res = await t.request(`/api/auth${concrete(path)}`, {
        method: "POST",
        headers: jsonHeaders(),
        body: "{}",
      });
      expect(res.status, path).toBe(404);
      expect(apiErrorSchema.parse(await res.json()).error.code).toBe("email_disabled");
    }
  });

  it("drops a client-sent x-overmark-client-ip", async () => {
    await t.user("ip@x.test"); // the first account, so sign-up is allowed
    const res = await t.request("/api/auth/sign-in/email", {
      method: "POST",
      headers: jsonHeaders({
        "x-overmark-client-ip": "6.6.6.6",
        "x-forwarded-for": "198.51.100.4",
      }),
      body: JSON.stringify({ email: "ip@x.test", password: TEST_PASSWORD }),
    });
    expect(res.status).toBe(200);
    const token = sessionCookie(res).split("=")[1]?.split(".")[0] ?? "";
    const [row] = await t.db
      .select({ ip: schema.session.ipAddress })
      .from(schema.session)
      .where(eq(schema.session.token, token));
    expect(row?.ip).toBe("198.51.100.4");
  });
});

describe.skipIf(!reachable)("sessions", () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await createTestApp({ openSignup: true });
  });
  afterAll(() => t?.close());

  const session = (headers: Record<string, string>) =>
    t.request("/api/auth/get-session", { headers });

  it("sign-up, sign-in and sign-out by cookie", async () => {
    const signUp = await t.signUp("cookie@x.test");
    expect(signUp.status).toBe(200);
    const { cookie } = await t.signIn("cookie@x.test");
    const res = await session({ cookie });
    expect(((await res.json()) as { user: { email: string } }).user.email).toBe("cookie@x.test");

    const out = await t.request("/api/auth/sign-out", {
      method: "POST",
      headers: jsonHeaders({ cookie }),
      body: "{}",
    });
    expect(out.status).toBe(200);
    expect(await (await session({ cookie })).json()).toBeNull();
  });

  it("refuses a wrong password and a short one at sign-up", async () => {
    await t.user("pw@x.test");
    const res = await t.request("/api/auth/sign-in/email", {
      method: "POST",
      headers: jsonHeaders(),
      body: JSON.stringify({ email: "pw@x.test", password: "wrong password!" }),
    });
    expect(res.status).toBe(401);
    const short = await t.request("/api/auth/sign-up/email", {
      method: "POST",
      headers: jsonHeaders(),
      body: JSON.stringify({ email: "short@x.test", password: "123456789", name: "s" }),
    });
    expect(short.status).toBe(400);
  });

  it("accepts the signed bearer token and rejects the raw session token", async () => {
    const { bearer } = await t.user("bearer@x.test");
    const signed = await session({ authorization: `Bearer ${bearer}` });
    expect(((await signed.json()) as { user: { email: string } }).user.email).toBe("bearer@x.test");

    const raw = bearer.split(".")[0] ?? "";
    expect(await (await session({ authorization: `Bearer ${raw}` })).json()).toBeNull();
    const forged = `${raw}.${"A".repeat(43)}=`;
    expect(await (await session({ authorization: `Bearer ${forged}` })).json()).toBeNull();
  });
});

describe.skipIf(!reachable)("instance admin claim", () => {
  it("the first account claims; a second does not change it", async () => {
    const t = await createTestApp({
      env: { ...cloudEnv, INSTANCE_ADMIN_EMAIL: "first@x.test" },
    });
    try {
      const first = await t.user("first@x.test");
      expect(await getAdminId(t.db)).toBe(first.userId);
      await t.user("second@x.test"); // cloud: open sign-up
      expect(await getAdminId(t.db)).toBe(first.userId);
      const audit = await t.db
        .select()
        .from(schema.auditLog)
        .where(eq(schema.auditLog.action, "instance.claim"));
      expect(audit).toHaveLength(1);
      expect(audit[0]).toMatchObject({
        actorType: "system",
        via: "system",
        targetId: first.userId,
      });
    } finally {
      await t.close();
    }
  });

  it("eight concurrent first sign-ups leave exactly one admin row naming one of them", async () => {
    const t = await createTestApp();
    try {
      const emails = Array.from({ length: 8 }, (_, i) => `racer${i}@x.test`);
      await Promise.all(emails.map((email) => t.signUp(email)));
      const rows = await t.db
        .select()
        .from(schema.instanceSetting)
        .where(eq(schema.instanceSetting.key, "instance_admin"));
      expect(rows).toHaveLength(1);
      const adminId = (rows[0]?.value as { userId: string } | undefined)?.userId ?? "";
      const [admin] = await t.db.select().from(schema.user).where(eq(schema.user.id, adminId));
      expect(emails).toContain(admin?.email);
    } finally {
      await t.close();
    }
  });

  it("with INSTANCE_ADMIN_EMAIL, another address is refused and creates nothing; the named one claims", async () => {
    const t = await createTestApp({ env: { INSTANCE_ADMIN_EMAIL: "Boss@x.test" } });
    try {
      const stranger = await t.signUp("stranger@x.test");
      expect(stranger.status).toBe(403);
      expect(((await stranger.json()) as { code: string }).code).toBe("SIGNUP_CLOSED");
      expect(await t.db.select().from(schema.user)).toHaveLength(0);
      expect(await getAdminId(t.db)).toBeNull();

      const boss = await t.user("boss@x.test");
      expect(await getAdminId(t.db)).toBe(boss.userId);
    } finally {
      await t.close();
    }
  });

  it("the boot-time claim repairs a missing row", async () => {
    const t = await createTestApp();
    try {
      const first = await t.user("first@x.test");
      await t.db
        .delete(schema.instanceSetting)
        .where(eq(schema.instanceSetting.key, "instance_admin"));
      const { claimAdmin } = await import("../services/instance");
      expect(await claimAdmin(t.db, t.config, { emailEnabled: false })).toBe(first.userId);
      expect(await getAdminId(t.db)).toBe(first.userId);
      expect(await claimAdmin(t.db, t.config, { emailEnabled: false })).toBeNull();
    } finally {
      await t.close();
    }
  });
});

describe.skipIf(!reachable)("email flows (recording mailer)", () => {
  let t: TestApp;
  let mailer: RecordingMailer;
  beforeAll(async () => {
    t = await createTestApp({ email: true, openSignup: true });
    mailer = t.mailer as RecordingMailer;
  });
  afterAll(() => t?.close());

  const signIn = (email: string, password = TEST_PASSWORD) =>
    t.request("/api/auth/sign-in/email", {
      method: "POST",
      headers: jsonHeaders(),
      body: JSON.stringify({ email, password }),
    });

  it("refuses sign-in until the email is verified, then works", async () => {
    const signUp = await t.signUp("verify@x.test");
    expect(signUp.status).toBe(200);
    const mail = await waitFor(() => mailer.last("verify@x.test", "verify-email"));
    expect((await signIn("verify@x.test")).status).toBe(403);

    const verify = await t.confirmLink(
      (mail.payload as { url: string }).url,
      bindingCookie(signUp),
    );
    expect(verify.status).toBe(200);
    expect((await signIn("verify@x.test")).status).toBe(200);
  });

  it("reset changes the password and revokes old sessions", async () => {
    const signUp = await t.signUp("reset@x.test");
    const verifyMail = await waitFor(() => mailer.last("reset@x.test", "verify-email"));
    await t.confirmLink((verifyMail.payload as { url: string }).url, bindingCookie(signUp));
    const old = await t.signIn("reset@x.test");

    const req = await t.request("/api/auth/request-password-reset", {
      method: "POST",
      headers: jsonHeaders(),
      body: JSON.stringify({ email: "reset@x.test", redirectTo: "/reset" }),
    });
    expect(req.status).toBe(200);
    const mail = await waitFor(() => mailer.last("reset@x.test", "reset-password"));
    const resetUrl = new URL((mail.payload as { url: string }).url);
    const token = resetUrl.pathname.split("/").pop() ?? "";

    const reset = await t.request("/api/auth/reset-password", {
      method: "POST",
      headers: jsonHeaders(),
      body: JSON.stringify({ token, newPassword: "a brand new passphrase" }),
    });
    expect(reset.status).toBe(200);
    expect((await signIn("reset@x.test")).status).toBe(401);
    expect((await signIn("reset@x.test", "a brand new passphrase")).status).toBe(200);
    const stale = await t.request("/api/auth/get-session", { headers: { cookie: old.cookie } });
    expect(await stale.json()).toBeNull();
  });

  it("magic link signs in", async () => {
    const res = await t.request("/api/auth/sign-in/magic-link", {
      method: "POST",
      headers: jsonHeaders(),
      body: JSON.stringify({ email: "magic@x.test", name: "Magic" }),
    });
    expect(res.status).toBe(200);
    const mail = await waitFor(() => mailer.last("magic@x.test", "magic-link"));
    expect(mail.payload).toMatchObject({ expiresInMinutes: 10 });
    const url = new URL((mail.payload as { url: string }).url);
    const verify = await t.confirmLink(`${url.pathname}${url.search}`);
    expect(verify.status).toBe(200);
    const { cookie } = { cookie: sessionCookie(verify) };
    const s = await t.request("/api/auth/get-session", { headers: { cookie } });
    expect(
      ((await s.json()) as { user: { email: string; emailVerified: boolean } }).user,
    ).toMatchObject({
      email: "magic@x.test",
      emailVerified: true,
    });
  });

  it("stores no clear token in verification", async () => {
    // Leave a reset and a magic-link token pending (verification emails are signed, not stored).
    await t.request("/api/auth/request-password-reset", {
      method: "POST",
      headers: jsonHeaders(),
      body: JSON.stringify({ email: "verify@x.test", redirectTo: "/reset" }),
    });
    await t.request("/api/auth/sign-in/magic-link", {
      method: "POST",
      headers: jsonHeaders(),
      body: JSON.stringify({ email: "verify@x.test" }),
    });
    await waitFor(() => mailer.last("verify@x.test", "magic-link"));
    await waitFor(() => mailer.last("verify@x.test", "reset-password"));
    const rows = await t.db.select().from(schema.verification);
    expect(rows.length).toBeGreaterThan(0);
    const tokens = mailer.sent.map((m) => {
      const url = new URL((m.payload as { url: string }).url);
      return url.searchParams.get("token") ?? url.pathname.split("/").pop() ?? "";
    });
    for (const row of rows) {
      for (const token of tokens) {
        expect(row.identifier).not.toContain(token);
        expect(row.value).not.toContain(token);
      }
    }
  });
});

describe.skipIf(!reachable)("magic link with sign-up closed", () => {
  it("queues nothing for an unknown address", async () => {
    const t = await createTestApp({ email: true });
    try {
      await t.signUp("admin@x.test");
      // With email on, the first account claims once verified; sign-up is invite-only after.
      await t.db.update(schema.user).set({ emailVerified: true });
      const { claimAdmin } = await import("../services/instance");
      expect(await claimAdmin(t.db, t.config, { emailEnabled: true })).not.toBeNull();
      const mailer = t.mailer as RecordingMailer;
      const res = await t.request("/api/auth/sign-in/magic-link", {
        method: "POST",
        headers: jsonHeaders(),
        body: JSON.stringify({ email: "nobody@x.test" }),
      });
      expect(res.status).toBe(200);
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(mailer.sent.filter((m) => m.template === "magic-link")).toHaveLength(0);
    } finally {
      await t.close();
    }
  });
});

describe.skipIf(!reachable)("request log", () => {
  it("never contains a reset token", async () => {
    const lines: string[] = [];
    const stream = new Writable({
      write(chunk, _enc, done) {
        lines.push(String(chunk));
        done();
      },
    });
    const t = await createTestApp({ email: true, logger: pino({ level: "info" }, stream) });
    try {
      const token = "SuperSecretResetToken123";
      await t.request(`/api/auth/reset-password/${token}?callbackURL=%2Freset`);
      const requests = lines.filter((line) => line.includes('"msg":"request"'));
      expect(requests.length).toBeGreaterThan(0);
      expect(requests.join("\n")).toContain("/api/auth/reset-password/:token");
      expect(lines.join("\n")).not.toContain(token);
    } finally {
      await t.close();
    }
  });

  it("V9: never contains a token, also when `?` arrives encoded as %3F or the path is mangled", async () => {
    const lines: string[] = [];
    const stream = new Writable({
      write(chunk, _enc, done) {
        lines.push(String(chunk));
        done();
      },
    });
    const t = await createTestApp({ email: true, logger: pino({ level: "info" }, stream) });
    try {
      const token = "eyJhbGciOiJIUzI1NiJ9.SecretVerifyToken.Sig";
      const paths = [
        `/api/auth/verify-email%3Ftoken=${token}`,
        `/api/auth/verify-email%3ftoken=${token}`,
        `/api/auth/verify-email?token=${token}`,
        `/api/auth/magic-link/verify%3Ftoken=${token}`,
        `/api/auth/verify-email/${token}`,
        `/api/auth/magic-link/verify/${token}`,
        `/api/auth/unknown/${token}`,
        `/api/v1/invites/lookup%3Ftoken=${token}`,
        `/invite%3Ftoken=${token}`,
        `/api/auth/reset-password%3Ftoken=${token}`,
      ];
      for (const path of paths) await t.request(path);
      const requests = lines.filter((line) => line.includes('"msg":"request"'));
      expect(requests).toHaveLength(paths.length);
      expect(lines.join("\n")).not.toContain("SecretVerifyToken");
      const logged = requests.map((line) => (JSON.parse(line) as { path: string }).path);
      expect(logged).toEqual([
        "/api/auth/verify-email",
        "/api/auth/verify-email",
        "/api/auth/verify-email",
        "/api/auth/magic-link/verify",
        "/api/auth/verify-email/…",
        "/api/auth/magic-link/verify/…",
        "/api/auth/…",
        "/api/v1/invites/lookup",
        "/invite",
        "/api/auth/reset-password",
      ]);
    } finally {
      await t.close();
    }
  });
});
