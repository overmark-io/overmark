import { Writable } from "node:stream";
import { schema } from "@overmark/db";
import { eq } from "drizzle-orm";
import { pino } from "pino";
import { describe, expect, it } from "vitest";
import { getAdminId, unverifiedAdminWarning } from "../services/instance";
import {
  bindingCookie,
  createTestApp,
  jsonHeaders,
  type RecordingMailer,
  sessionCookie,
  TEST_ORIGIN,
  type TestApp,
} from "../test/harness";
import { waitFor } from "../test/helpers";
import { databaseReachable } from "../test-db";
import { hasBinding, SIGNUP_BINDING_COOKIE } from "./signup-binding";

// Review N4 (emailed links change nothing on GET), N5 (Better Auth bodies validated, nothing
// unsafe in the log, the earlier name reset), N6 (sign-up answer does not tell new from known
// addresses), N7 (malformed binding cookie), N8 (reset verifies; duplicate cookies), N9.

const reachable = await databaseReachable();

function capturingLogger() {
  const lines: string[] = [];
  const stream = new Writable({
    write(chunk, _encoding, callback) {
      lines.push(String(chunk));
      callback();
    },
  });
  return { logger: pino({ level: "debug" }, stream), lines };
}

function helpers(t: TestApp) {
  const mailer = t.mailer as RecordingMailer;
  const signUp = (email: string, password: string, name = email.split("@")[0], cookie?: string) =>
    t.request("/api/auth/sign-up/email", {
      method: "POST",
      headers: jsonHeaders(cookie ? { cookie } : {}),
      body: JSON.stringify({ email, password, name }),
    });
  const signIn = (email: string, password: string) =>
    t.request("/api/auth/sign-in/email", {
      method: "POST",
      headers: jsonHeaders(),
      body: JSON.stringify({ email, password }),
    });
  const link = async (email: string, template: "verify-email" | "magic-link", seen = 0) => {
    const mail = await waitFor(
      () => mailer.sent.filter((m) => m.to === email && m.template === template)[seen],
    );
    const url = new URL((mail.payload as { url: string }).url);
    return `${url.pathname}${url.search}`;
  };
  const userRow = async (email: string) => {
    const [row] = await t.db.select().from(schema.user).where(eq(schema.user.email, email));
    if (!row) throw new Error(`no user ${email}`);
    return row;
  };
  const counts = async (userId: string) => ({
    accounts: (await t.db.select().from(schema.account).where(eq(schema.account.userId, userId)))
      .length,
    sessions: (await t.db.select().from(schema.session).where(eq(schema.session.userId, userId)))
      .length,
  });
  return { mailer, signUp, signIn, link, userRow, counts };
}

describe.skipIf(!reachable)("N4: emailed links do nothing on GET", () => {
  it("a cookie-less GET of the confirmation link changes nothing and signs nobody in", async () => {
    const t = await createTestApp({ email: true });
    try {
      const h = helpers(t);
      const res = await h.signUp("first@x.test", "my-own-password");
      const link = await h.link("first@x.test", "verify-email");
      expect(link).not.toContain("callbackURL");

      // The scanner: GET, no cookie, several times.
      for (let i = 0; i < 3; i++) {
        const scan = await t.request(link);
        expect(scan.status).toBe(200);
        expect(scan.headers.getSetCookie()).toEqual([]);
        const html = await scan.text();
        expect(html).toContain('<form method="post" action="/api/auth/verify-email">');
        expect(html).not.toContain("<script");
      }
      const user = await h.userRow("first@x.test");
      expect(user.emailVerified).toBe(false);
      expect(await h.counts(user.id)).toEqual({ accounts: 1, sessions: 0 });
      expect(await getAdminId(t.db)).toBeNull();

      // The person, in the sign-up browser: the password stays, and they are signed in.
      const confirm = await t.confirmLink(link, bindingCookie(res));
      expect(confirm.status).toBe(200);
      expect(await confirm.text()).toContain("Your password is unchanged");
      sessionCookie(confirm);
      expect((await h.userRow("first@x.test")).emailVerified).toBe(true);
      expect((await h.signIn("first@x.test", "my-own-password")).status).toBe(200);
    } finally {
      await t.close();
    }
  });

  it("from another browser the page says the password was removed and how to set one", async () => {
    const t = await createTestApp({ email: true });
    try {
      const h = helpers(t);
      await h.signUp("phone@x.test", "my-own-password", "Mallory");
      const confirm = await t.confirmLink(await h.link("phone@x.test", "verify-email"));
      expect(confirm.status).toBe(200);
      const html = await confirm.text();
      expect(html).toContain("The password chosen at sign-up was removed.");
      expect(html).toContain("Forgot password");
      const user = await h.userRow("phone@x.test");
      expect(user.emailVerified).toBe(true);
      expect(await h.counts(user.id)).toEqual({ accounts: 0, sessions: 1 });
      // N5: the earlier person's name (and image) are reset too.
      expect(user.name).toBe("phone");
      expect(user.image).toBeNull();
      expect((await h.signIn("phone@x.test", "my-own-password")).status).toBe(401);
    } finally {
      await t.close();
    }
  });

  it("the confirming POST is refused cross-site, without Origin, and without a token", async () => {
    const t = await createTestApp({ email: true });
    try {
      const h = helpers(t);
      await h.signUp("csrf@x.test", "my-own-password");
      const link = await h.link("csrf@x.test", "verify-email");
      const token = new URL(link, TEST_ORIGIN).searchParams.get("token") ?? "";
      const post = (headers: Record<string, string>, body: string) =>
        t.request("/api/auth/verify-email", {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded", ...headers },
          body,
        });
      const body = new URLSearchParams({ token }).toString();
      expect((await post({ origin: "https://evil.example" }, body)).status).toBe(403);
      expect((await post({}, body)).status).toBe(403);
      expect((await post({ origin: "null" }, body)).status).toBe(403);
      expect((await post({ origin: TEST_ORIGIN }, "")).status).toBe(400);
      expect((await post({ origin: TEST_ORIGIN }, "token=a%00b")).status).toBe(400);
      expect((await h.userRow("csrf@x.test")).emailVerified).toBe(false);
    } finally {
      await t.close();
    }
  });

  it("V8: no page carries an inline style attribute; everything is in the hashed style block", async () => {
    const t = await createTestApp({ email: true });
    try {
      const h = helpers(t);
      const res = await h.signUp("styled@x.test", "my-own-password");
      const link = await h.link("styled@x.test", "verify-email");
      const pages = [
        await (await t.request(link)).text(),
        await (await t.confirmLink(link, bindingCookie(res))).text(),
        await (await t.confirmLink(link)).text(),
        await (await t.request("/api/auth/verify-email?token=")).text(),
      ];
      for (const html of pages) {
        expect(html).not.toMatch(/\sstyle\s*=/i);
        expect(html.match(/<style>/g)).toHaveLength(1);
      }
      // The result page's Continue link keeps its spacing through a class.
      expect(pages[1]).toContain('<p class="continue">');
      expect(pages[1]).toContain(".continue{margin-top:20px}");
    } finally {
      await t.close();
    }
  });

  it("the pages cannot be framed and load nothing from elsewhere", async () => {
    const t = await createTestApp({ email: true });
    try {
      const h = helpers(t);
      await h.signUp("frame@x.test", "my-own-password");
      const page = await t.request(await h.link("frame@x.test", "verify-email"));
      expect(page.headers.get("x-frame-options")).toBe("DENY");
      const csp = page.headers.get("content-security-policy") ?? "";
      expect(csp).toContain("frame-ancestors 'none'");
      expect(csp).toContain("default-src 'none'");
      expect(csp).toContain("form-action 'self'");
      expect(page.headers.get("cache-control")).toBe("no-store");
      // Browsers send `Origin: null` on a form POST from a no-referrer page, which the check
      // refuses; same-origin keeps the real Origin and still sends nothing elsewhere.
      expect(page.headers.get("referrer-policy")).toBe("same-origin");
      const html = await page.text();
      expect(html).not.toMatch(/https?:\/\/(?!localhost)/);
      expect(html).toContain('name="viewport"');
      expect(html).not.toContain('name="referrer"');
    } finally {
      await t.close();
    }
  });

  it("a cookie-less GET of a magic link signs nobody in and leaves the link usable", async () => {
    const t = await createTestApp({ email: true, openSignup: true });
    try {
      const h = helpers(t);
      await t.signUp("someone@x.test");
      await t.db.update(schema.user).set({ emailVerified: true });
      await t.request("/api/auth/sign-in/magic-link", {
        method: "POST",
        headers: jsonHeaders(),
        body: JSON.stringify({ email: "someone@x.test" }),
      });
      const link = await h.link("someone@x.test", "magic-link");
      const scan = await t.request(link);
      expect(scan.status).toBe(200);
      expect(scan.headers.getSetCookie()).toEqual([]);
      const confirm = await t.confirmLink(link);
      expect(confirm.status).toBe(200);
      sessionCookie(confirm);
      // Used once: a second confirmation is refused.
      expect((await t.confirmLink(link)).status).toBe(400);
    } finally {
      await t.close();
    }
  });

  it("a bad or reused token answers a page, never a 500", async () => {
    const t = await createTestApp({ email: true });
    try {
      expect((await t.request("/api/auth/verify-email?token=")).status).toBe(400);
      expect((await t.request("/api/auth/verify-email?token=a%00b")).status).toBe(400);
      const bogus = await t.confirmLink("/api/auth/verify-email?token=not.a.jwt");
      expect(bogus.status).toBe(400);
      expect(await bogus.text()).toContain("This link does not work");
    } finally {
      await t.close();
    }
  });
});

describe.skipIf(!reachable)("N5: Better Auth request bodies", () => {
  it("NUL bytes, long or control-character names and images are 400, and nothing unsafe is logged", async () => {
    const { logger, lines } = capturingLogger();
    const t = await createTestApp({ openSignup: true, logger });
    try {
      const u = await t.user("user@x.test");
      const call = (path: string, body: unknown, cookie?: string) =>
        t.request(`/api/auth${path}`, {
          method: "POST",
          headers: jsonHeaders(cookie ? { cookie } : {}),
          body: JSON.stringify(body),
        });
      const cases: [string, unknown, string?][] = [
        ["/update-user", { name: "a\u0000b" }, u.cookie],
        ["/update-user", { image: "a\u0000b" }, u.cookie],
        ["/update-user", { image: "https://evil.example/x.png" }, u.cookie],
        ["/update-user", { name: "x".repeat(81) }, u.cookie],
        ["/update-user", { name: "line\nbreak" }, u.cookie],
        ["/update-user", { name: "   " }, u.cookie],
        ["/revoke-session", { token: "a\u0000b" }, u.cookie],
        ["/sign-up/email", { email: "n@x.test", password: "long enough pw", name: "a\u0000b" }],
        [
          "/sign-up/email",
          { email: "n@x.test", password: "long enough pw", name: "x".repeat(3000) },
        ],
        ["/sign-up/email", { email: "n@x.test", password: "long enough pw" }],
        [
          "/sign-up/email",
          { email: "n@x.test", password: "long enough pw", name: "N", image: "https://e.x/i" },
        ],
        ["/sign-in/email", { email: "user@x.test", password: "a\u0000b" }],
      ];
      for (const [path, body, cookie] of cases) {
        const res = await call(path, body, cookie);
        expect(res.status, `${path} ${JSON.stringify(body)}`).toBe(400);
        expect(((await res.json()) as { error: { code: string } }).error.code).toBe("validation");
      }
      // A good name still works.
      expect((await call("/update-user", { name: "Ada Lovelace" }, u.cookie)).status).toBe(200);
      const log = lines.join("");
      expect(log).not.toContain("params");
      expect(log).not.toContain("SERVER_ERROR");
      expect(log).not.toMatch(/"stack"/);
      expect(log).not.toContain('update \\"user\\"');
    } finally {
      await t.close();
    }
  });

  it("an unexpected error inside Better Auth reaches our handler: 500 internal, no parameters, nothing on stdout", async () => {
    const { logger, lines } = capturingLogger();
    const t = await createTestApp({ openSignup: true, logger });
    const printed: string[] = [];
    const original = console.error;
    console.error = (...args: unknown[]) => {
      printed.push(args.map(String).join(" "));
    };
    try {
      const u = await t.user("boom@x.test");
      // Make the session table refuse writes so update-user's session refresh fails in SQL.
      await t.db.execute(
        // A name Postgres refuses at the column level: the check fails inside Better Auth.
        (await import("drizzle-orm"))
          .sql`alter table "user" add constraint boom check (name <> 'Boom Boom')`,
      );
      const res = await t.request("/api/auth/update-user", {
        method: "POST",
        headers: jsonHeaders({ cookie: u.cookie }),
        body: JSON.stringify({ name: "Boom Boom" }),
      });
      expect(res.status).toBe(500);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe("internal");
      const log = lines.join("");
      expect(log).toContain("unhandled error");
      expect(log).not.toContain("Boom Boom");
      expect(log).not.toContain("params");
      expect(printed.join("")).not.toContain("SERVER_ERROR");
    } finally {
      console.error = original;
      await t.close();
    }
  });

  it("V2: every body content type except JSON is refused with 415, and nothing is created", async () => {
    const t = await createTestApp({ email: true, openSignup: true });
    try {
      const h = helpers(t);
      const first = await h.signUp("formuser@x.test", "my-own-password");
      await t.confirmLink(await h.link("formuser@x.test", "verify-email"), bindingCookie(first));
      const u = { cookie: sessionCookie(await h.signIn("formuser@x.test", "my-own-password")) };
      const send = (path: string, type: string | null, body: string, cookie?: string) =>
        t.request(`/api/auth${path}`, {
          method: "POST",
          headers: {
            origin: TEST_ORIGIN,
            ...(type === null ? {} : { "content-type": type }),
            ...(cookie ? { cookie } : {}),
          },
          body,
        });
      const form = (fields: Record<string, string>) => new URLSearchParams(fields).toString();
      const signUp = (name: string, extra: Record<string, string> = {}) =>
        form({ email: "form@x.test", password: "long enough pw", name, ...extra });
      const urlencoded = "application/x-www-form-urlencoded";
      const cases: [string, string | null, string, string?][] = [
        // The report's reproduction: a 3 kB name with a link and an image URL.
        [
          "/sign-up/email",
          urlencoded,
          signUp(`Your account is locked. Open https://evil.example/unlock ${"x".repeat(3000)}`, {
            image: "https://evil.example/pixel.png",
          }),
        ],
        ["/sign-up/email", urlencoded, signUp("line\r\nbreak \u001b esc \u0085")],
        ["/sign-up/email", urlencoded, signUp("")],
        ["/sign-up/email", urlencoded, signUp("a\u0000b")],
        ["/sign-up/email", `${urlencoded}; charset=utf-8`, signUp("Fine Name")],
        ["/sign-up/email", "multipart/form-data; boundary=x", "--x--"],
        ["/sign-up/email", "text/plain", JSON.stringify({ email: "form@x.test" })],
        ["/sign-up/email", "application/json5", "{}"],
        ["/sign-up/email", null, JSON.stringify({ email: "form@x.test", name: "N" })],
        ["/sign-in/email", urlencoded, form({ email: "formuser@x.test", password: "x" })],
        ["/update-user", urlencoded, form({ name: "x".repeat(300) }), u.cookie],
        ["/sign-in/magic-link", urlencoded, form({ email: "formuser@x.test" })],
        ["/request-password-reset", urlencoded, form({ email: "formuser@x.test" })],
      ];
      for (const [path, type, body, cookie] of cases) {
        const res = await send(path, type, body, cookie);
        expect(res.status, `${path} ${type}`).toBe(415);
        expect(((await res.json()) as { error: { code: string } }).error.code).toBe(
          "unsupported_media_type",
        );
      }
      const rows = await t.db
        .select()
        .from(schema.user)
        .where(eq(schema.user.email, "form@x.test"));
      expect(rows).toEqual([]);
      // JSON still works, with or without a charset.
      const ok = await send(
        "/sign-up/email",
        "application/json; charset=utf-8",
        JSON.stringify({ email: "json@x.test", password: "long enough pw", name: "Json" }),
      );
      expect(ok.status).toBe(200);
      // A body-less POST (sign-out) still works without a content type.
      expect((await send("/sign-out", null, "", u.cookie)).status).toBe(200);
      // The emailed link's confirmation is form-encoded and goes to our own handler.
      await h.signUp("formlink@x.test", "my-own-password");
      const link = await h.link("formlink@x.test", "verify-email");
      const token = new URL(link, TEST_ORIGIN).searchParams.get("token") ?? "";
      const confirmed = await send("/verify-email", urlencoded, form({ token }));
      expect(confirmed.status).toBe(200);
      expect(await confirmed.text()).toContain("Email address confirmed");
      expect((await h.userRow("formlink@x.test")).emailVerified).toBe(true);
    } finally {
      await t.close();
    }
  });

  it("V2: an email address over 254 characters is refused", async () => {
    const t = await createTestApp({ openSignup: true });
    try {
      const at = "@x.test";
      const long = `${"a".repeat(255 - at.length)}${at}`;
      const fits = `${"b".repeat(254 - at.length)}${at}`;
      expect(long).toHaveLength(255);
      const call = (path: string, body: unknown) =>
        t.request(`/api/auth${path}`, {
          method: "POST",
          headers: jsonHeaders(),
          body: JSON.stringify(body),
        });
      for (const path of ["/sign-up/email", "/sign-in/email"]) {
        const res = await call(path, { email: long, password: "long enough pw", name: "Long" });
        expect(res.status, path).toBe(400);
        expect(await res.json()).toMatchObject({
          error: { code: "validation", details: { field: "email" } },
        });
      }
      const ok = await call("/sign-up/email", {
        email: fits,
        password: "long enough pw",
        name: "B",
      });
      expect(ok.status).toBe(200);
    } finally {
      await t.close();
    }
  });

  it("the confirmation email carries no name chosen by the person who signed up", async () => {
    const t = await createTestApp({ email: true });
    try {
      const h = helpers(t);
      await h.signUp("victim@x.test", "my-own-password", "Your account is locked go to evil");
      const mail = await waitFor(() => h.mailer.last("victim@x.test", "verify-email"));
      expect(JSON.stringify(mail.payload)).not.toContain("locked");
    } finally {
      await t.close();
    }
  });
});

describe.skipIf(!reachable)("N6, N7, N8: the sign-up binding cookie", () => {
  it("N6: new and known addresses get the same sign-up answer, cookie included", async () => {
    const t = await createTestApp({ email: true, openSignup: true });
    try {
      const h = helpers(t);
      const first = await h.signUp("taken@x.test", "first-password-1");
      await t.confirmLink(await h.link("taken@x.test", "verify-email"), bindingCookie(first));
      const unverified = await h.signUp("pending@x.test", "first-password-2");
      expect(unverified.status).toBe(200);
      const shape = async (res: Response) => ({
        status: res.status,
        body: await res.json(),
        cookies: res.headers
          .getSetCookie()
          .map((c) => c.replace(/=[^;]*/, "=…"))
          .sort(),
      });
      const fresh = await shape(await h.signUp("fresh@x.test", "some-password-1"));
      const known = await shape(await h.signUp("taken@x.test", "some-password-1"));
      const pending = await shape(await h.signUp("pending@x.test", "some-password-1"));
      expect(known.cookies).toEqual(fresh.cookies);
      expect(pending.cookies).toEqual(fresh.cookies);
      expect(fresh.cookies.some((c) => c.startsWith(SIGNUP_BINDING_COOKIE))).toBe(true);
      // Better Auth's generic body: same keys; the user ids differ by design.
      expect(Object.keys(known.body as object).sort()).toEqual(
        Object.keys(fresh.body as object).sort(),
      );
      // The cookie for a known address binds nothing.
      const taken = await h.userRow("taken@x.test");
      const again = await h.signUp("taken@x.test", "x-password-123");
      expect(
        hasBinding(t.config.authSecret, bindingCookie(again).split("=")[1] ?? "", taken.id),
      ).toBe(false);
    } finally {
      await t.close();
    }
  });

  it("N7: a malformed binding cookie is treated as absent, never a 500", async () => {
    const t = await createTestApp({ email: true });
    try {
      const h = helpers(t);
      const bad = `${SIGNUP_BINDING_COOKIE}=%E0%A4%A`;
      const res = await h.signUp("bad@x.test", "my-own-password", "bad", bad);
      expect(res.status).toBe(200);
      const binding = bindingCookie(res);
      const user = await h.userRow("bad@x.test");
      expect(hasBinding(t.config.authSecret, binding.split("=")[1] ?? "", user.id)).toBe(true);
      // On the link, the bad value next to the good one changes nothing.
      const confirm = await t.confirmLink(
        await h.link("bad@x.test", "verify-email"),
        `${bad}; ${binding}`,
      );
      expect(confirm.status).toBe(200);
      expect((await h.signIn("bad@x.test", "my-own-password")).status).toBe(200);
    } finally {
      await t.close();
    }
  });

  it("N8: a cookie of the same name placed in front does not hide the real binding", async () => {
    const t = await createTestApp({ email: true });
    try {
      const h = helpers(t);
      const res = await h.signUp("dup@x.test", "my-own-password");
      const real = bindingCookie(res);
      const planted = `${SIGNUP_BINDING_COOKIE}=${"A".repeat(43)}`;
      const confirm = await t.confirmLink(
        await h.link("dup@x.test", "verify-email"),
        `${planted}; ${real}`,
      );
      expect(await confirm.text()).toContain("Your password is unchanged");
      expect((await h.signIn("dup@x.test", "my-own-password")).status).toBe(200);
    } finally {
      await t.close();
    }
  });

  it("N8: a password set by an emailed reset on an unverified account survives a later confirmation click", async () => {
    const t = await createTestApp({ email: true, openSignup: true });
    try {
      const h = helpers(t);
      // A squatter signed up first; the owner uses "forgot password" instead of the link.
      const squat = await h.signUp("owner@x.test", "attacker-password-1");
      const squatSession = await h.signIn("owner@x.test", "attacker-password-1");
      expect(squat.status).toBe(200);
      expect(squatSession.status).toBe(403);
      await t.request("/api/auth/request-password-reset", {
        method: "POST",
        headers: jsonHeaders(),
        body: JSON.stringify({ email: "owner@x.test", redirectTo: "/reset" }),
      });
      const mail = await waitFor(() => h.mailer.last("owner@x.test", "reset-password"));
      const token = new URL((mail.payload as { url: string }).url).pathname.split("/").pop();
      const reset = await t.request("/api/auth/reset-password", {
        method: "POST",
        headers: jsonHeaders(),
        body: JSON.stringify({ token, newPassword: "owner-password-99" }),
      });
      expect(reset.status).toBe(200);
      const user = await h.userRow("owner@x.test");
      expect(user.emailVerified).toBe(true);
      expect((await h.counts(user.id)).sessions).toBe(0);
      // Signing in works at once (no confirmation needed), and an old link changes nothing.
      expect((await h.signIn("owner@x.test", "owner-password-99")).status).toBe(200);
      const later = await t.confirmLink(await h.link("owner@x.test", "verify-email"));
      expect(await later.text()).toContain("already confirmed");
      expect((await h.signIn("owner@x.test", "owner-password-99")).status).toBe(200);
      expect((await h.signIn("owner@x.test", "attacker-password-1")).status).toBe(401);
    } finally {
      await t.close();
    }
  });
});

describe.skipIf(!reachable)(
  "V5: the squatter's name goes on every path that proves the address",
  () => {
    it("a password reset on a squatted, unverified address resets the name and image", async () => {
      const t = await createTestApp({ email: true, openSignup: true });
      try {
        const h = helpers(t);
        await h.signUp("reset-owner@x.test", "attacker-password-1", "Mallory");
        const squatter = await h.userRow("reset-owner@x.test");
        await t.db
          .update(schema.user)
          .set({ image: "https://evil.example/pixel.png" })
          .where(eq(schema.user.id, squatter.id));
        await t.request("/api/auth/request-password-reset", {
          method: "POST",
          headers: jsonHeaders(),
          body: JSON.stringify({ email: "reset-owner@x.test", redirectTo: "/reset" }),
        });
        const mail = await waitFor(() => h.mailer.last("reset-owner@x.test", "reset-password"));
        const token = new URL((mail.payload as { url: string }).url).pathname.split("/").pop();
        const reset = await t.request("/api/auth/reset-password", {
          method: "POST",
          headers: jsonHeaders(),
          body: JSON.stringify({ token, newPassword: "owner-password-99" }),
        });
        expect(reset.status).toBe(200);
        const user = await h.userRow("reset-owner@x.test");
        expect(user.emailVerified).toBe(true);
        expect(user.name).toBe("reset-owner");
        expect(user.image).toBeNull();
        // A verified account's reset leaves its name alone.
        await t.db
          .update(schema.user)
          .set({ name: "Chosen Later" })
          .where(eq(schema.user.id, user.id));
        await t.request("/api/auth/request-password-reset", {
          method: "POST",
          headers: jsonHeaders(),
          body: JSON.stringify({ email: "reset-owner@x.test", redirectTo: "/reset" }),
        });
        const second = await waitFor(() => {
          const all = h.mailer.sent.filter(
            (m) => m.to === "reset-owner@x.test" && m.template === "reset-password",
          );
          return all.length >= 2 ? all.at(-1) : undefined;
        });
        const again = new URL((second.payload as { url: string }).url).pathname.split("/").pop();
        await t.request("/api/auth/reset-password", {
          method: "POST",
          headers: jsonHeaders(),
          body: JSON.stringify({ token: again, newPassword: "owner-password-100" }),
        });
        expect((await h.userRow("reset-owner@x.test")).name).toBe("Chosen Later");
      } finally {
        await t.close();
      }
    });

    it("a magic link on a squatted, unverified address resets the name and the page says the password was removed", async () => {
      const t = await createTestApp({ email: true, openSignup: true });
      try {
        const h = helpers(t);
        await h.signUp("magic-owner@x.test", "attacker-password-1", "Mallory");
        await t.request("/api/auth/sign-in/magic-link", {
          method: "POST",
          headers: jsonHeaders(),
          body: JSON.stringify({ email: "magic-owner@x.test" }),
        });
        const res = await t.confirmLink(await h.link("magic-owner@x.test", "magic-link"));
        expect(res.status).toBe(200);
        const html = await res.text();
        expect(html).toContain("You are signed in");
        expect(html).toContain("The password chosen at sign-up was removed.");
        expect(html).toContain("Forgot password");
        sessionCookie(res);
        const user = await h.userRow("magic-owner@x.test");
        expect(user.emailVerified).toBe(true);
        expect(user.name).toBe("magic-owner");
        expect(user.image).toBeNull();
        expect(await h.counts(user.id)).toEqual({ accounts: 0, sessions: 1 });
        expect((await h.signIn("magic-owner@x.test", "attacker-password-1")).status).toBe(401);
      } finally {
        await t.close();
      }
    });

    it("a magic link for a verified account keeps its name and password and says nothing was removed", async () => {
      const t = await createTestApp({ email: true, openSignup: true });
      try {
        const h = helpers(t);
        const first = await h.signUp("kept@x.test", "my-own-password", "Kept Name");
        await t.confirmLink(await h.link("kept@x.test", "verify-email"), bindingCookie(first));
        await t.request("/api/auth/sign-in/magic-link", {
          method: "POST",
          headers: jsonHeaders(),
          body: JSON.stringify({ email: "kept@x.test" }),
        });
        const res = await t.confirmLink(await h.link("kept@x.test", "magic-link"));
        const html = await res.text();
        expect(html).toContain("You are signed in");
        expect(html).not.toContain("removed");
        expect((await h.userRow("kept@x.test")).name).toBe("Kept Name");
        expect((await h.signIn("kept@x.test", "my-own-password")).status).toBe(200);
      } finally {
        await t.close();
      }
    });
  },
);

describe.skipIf(!reachable)("N9: an instance admin claimed before email was on", () => {
  it("is reported at boot while unverified with email on, and not otherwise", async () => {
    const off = await createTestApp();
    try {
      await off.user("early@x.test");
      expect(await unverifiedAdminWarning(off.db, { emailEnabled: false })).toBeNull();
      expect(await unverifiedAdminWarning(off.db, { emailEnabled: true })).toMatch(
        /forgot password/,
      );
      await off.db.update(schema.user).set({ emailVerified: true });
      expect(await unverifiedAdminWarning(off.db, { emailEnabled: true })).toBeNull();
    } finally {
      await off.close();
    }
  });
});
