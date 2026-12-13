import { randomBytes } from "node:crypto";
import { schema } from "@overmark/db";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { getAdminId } from "../services/instance";
import {
  bindingCookie,
  createTestApp,
  jsonHeaders,
  type RecordingMailer,
  sessionCookie,
  type TestApp,
} from "../test/harness";
import { waitFor } from "../test/helpers";
import { databaseReachable } from "../test-db";
import { addBinding, hasBinding, SIGNUP_BINDING_COOKIE } from "./signup-binding";

const reachable = await databaseReachable();

const SECRET = "s".repeat(48);

describe("binding cookie value", () => {
  it("carries one MAC per pending sign-up and recognises only its own users", () => {
    const one = addBinding(SECRET, null, "user-1");
    const two = addBinding(SECRET, one, "user-2");
    expect(hasBinding(SECRET, two, "user-1")).toBe(true);
    expect(hasBinding(SECRET, two, "user-2")).toBe(true);
    expect(hasBinding(SECRET, two, "user-3")).toBe(false);
    expect(hasBinding("t".repeat(48), two, "user-1")).toBe(false);
    expect(hasBinding(SECRET, null, "user-1")).toBe(false);
    expect(hasBinding(SECRET, "garbage", "user-1")).toBe(false);
  });

  it("keeps at most five bindings, newest last", () => {
    let value: string | null = null;
    for (let i = 0; i < 7; i++) value = addBinding(SECRET, value, `user-${i}`);
    expect(value?.split(".")).toHaveLength(5);
    expect(hasBinding(SECRET, value, "user-0")).toBe(false);
    expect(hasBinding(SECRET, value, "user-6")).toBe(true);
  });

  it("V4: decoys never push out a binding; they replace each other", () => {
    let value = addBinding(SECRET, null, "real");
    for (let i = 0; i < 50; i++) {
      value = addBinding(SECRET, value, null);
      expect(hasBinding(SECRET, value, "real"), `after ${i + 1} decoys`).toBe(true);
      expect(value.split(".")).toHaveLength(Math.min(i + 2, 5));
    }
    // A decoy binds nobody, and looks like a binding: 43 base64url characters.
    const last = value.split(".").at(-1) ?? "";
    expect(last).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(hasBinding(SECRET, last, "real")).toBe(false);
  });

  it("V4: five real bindings lose their oldest once to a decoy, then never again", () => {
    let value: string | null = null;
    for (let i = 0; i < 5; i++) value = addBinding(SECRET, value, `user-${i}`);
    value = addBinding(SECRET, value, null);
    expect(hasBinding(SECRET, value, "user-0")).toBe(false);
    for (let i = 0; i < 10; i++) value = addBinding(SECRET, value, null);
    for (let i = 1; i < 5; i++) expect(hasBinding(SECRET, value, `user-${i}`)).toBe(true);
  });
});

/** Helpers over one email-on test app. */
function flows(t: TestApp) {
  const mailer = t.mailer as RecordingMailer;
  const signUp = (email: string, password: string) =>
    t.request("/api/auth/sign-up/email", {
      method: "POST",
      headers: jsonHeaders(),
      body: JSON.stringify({ email, password, name: email.split("@")[0] }),
    });
  const signIn = (email: string, password: string) =>
    t.request("/api/auth/sign-in/email", {
      method: "POST",
      headers: jsonHeaders(),
      body: JSON.stringify({ email, password }),
    });
  /** The newest confirmation link in the mailbox, after `seen` messages to it. */
  const confirmation = async (email: string, seen = 0) => {
    const mail = await waitFor(
      () => mailer.sent.filter((m) => m.to === email && m.template === "verify-email")[seen],
    );
    const url = new URL((mail.payload as { url: string }).url);
    url.searchParams.delete("callbackURL");
    return `${url.pathname}${url.search}`;
  };
  const me = async (cookie: string) => {
    const res = await t.request("/api/v1/me", { headers: { cookie } });
    return (await res.json()) as { isInstanceAdmin: boolean; user: { emailVerified: boolean } };
  };
  const setupRequired = async () =>
    ((await (await t.request("/api/v1/instance")).json()) as { setupRequired: boolean })
      .setupRequired;
  const userRow = async (email: string) => {
    const [row] = await t.db.select().from(schema.user).where(eq(schema.user.email, email));
    if (!row) throw new Error(`no user ${email}`);
    return row;
  };
  const credentialCount = async (userId: string) =>
    (await t.db.select().from(schema.account).where(eq(schema.account.userId, userId))).length;
  const sessionCount = async (userId: string) =>
    (await t.db.select().from(schema.session).where(eq(schema.session.userId, userId))).length;
  const resetPassword = async (email: string, newPassword: string) => {
    await t.request("/api/auth/request-password-reset", {
      method: "POST",
      headers: jsonHeaders(),
      body: JSON.stringify({ email, redirectTo: "/reset" }),
    });
    const mail = await waitFor(() => mailer.last(email, "reset-password"));
    const token = new URL((mail.payload as { url: string }).url).pathname.split("/").pop();
    return t.request("/api/auth/reset-password", {
      method: "POST",
      headers: jsonHeaders(),
      body: JSON.stringify({ token, newPassword }),
    });
  };
  return {
    mailer,
    signUp,
    signIn,
    confirmation,
    me,
    setupRequired,
    userRow,
    credentialCount,
    sessionCount,
    resetPassword,
  };
}

describe.skipIf(!reachable)("C1: verification is bound to the browser that signed up", () => {
  it("squatter first, then the owner: the owner's click verifies, the squatter's password is gone, and only then is there an admin", async () => {
    const t = await createTestApp({
      email: true,
      env: { INSTANCE_ADMIN_EMAIL: "installer@x.test" },
    });
    try {
      const f = flows(t);
      const squat = await f.signUp("installer@x.test", "attacker-password-1");
      expect(squat.status).toBe(200);
      // An unverified account never holds the role.
      expect(await getAdminId(t.db)).toBeNull();
      expect(await f.setupRequired()).toBe(true);

      // The installer signs up too: generic answer, nothing created or replaced. The answer
      // carries a binding cookie like any sign-up (N6), but not one for this account.
      const own = await f.signUp("installer@x.test", "owner-password-12");
      expect(own.status).toBe(200);
      expect(own.headers.getSetCookie().some((c) => c.startsWith(SIGNUP_BINDING_COOKIE))).toBe(
        true,
      );
      expect(await t.db.select().from(schema.user)).toHaveLength(1);
      // ... and gets a fresh confirmation link of their own.
      const link = await f.confirmation("installer@x.test", 1);

      const verify = await t.confirmLink(link);
      expect(verify.status).toBe(200);
      const cookie = sessionCookie(verify);
      expect(await f.me(cookie)).toMatchObject({
        isInstanceAdmin: true,
        user: { emailVerified: true },
      });
      expect(await f.setupRequired()).toBe(false);

      const user = await f.userRow("installer@x.test");
      expect(await f.credentialCount(user.id)).toBe(0);
      expect((await f.signIn("installer@x.test", "attacker-password-1")).status).toBe(401);
      expect((await f.signIn("installer@x.test", "owner-password-12")).status).toBe(401);
      // The installer's own session (from the click) is the only one.
      expect(await f.sessionCount(user.id)).toBe(1);

      // They set a password through reset.
      expect((await f.resetPassword("installer@x.test", "owner-password-34")).status).toBe(200);
      expect((await f.signIn("installer@x.test", "owner-password-34")).status).toBe(200);
      expect((await f.signIn("installer@x.test", "attacker-password-1")).status).toBe(401);
    } finally {
      await t.close();
    }
  });

  it("the squatter's own first confirmation link, opened by the owner, also drops the squatter's password", async () => {
    const t = await createTestApp({ email: true, openSignup: true });
    try {
      const f = flows(t);
      await f.signUp("victim@x.test", "attacker-password-2");
      const verify = await t.confirmLink(await f.confirmation("victim@x.test"));
      expect(verify.status).toBe(200);
      expect((await f.signIn("victim@x.test", "attacker-password-2")).status).toBe(401);
    } finally {
      await t.close();
    }
  });

  it("owner first, then a squatter: the squatter's password is never stored, and the owner keeps theirs", async () => {
    const t = await createTestApp({ email: true });
    try {
      const f = flows(t);
      const own = await f.signUp("owner@x.test", "owner-password-12");
      const binding = bindingCookie(own);
      const squat = await f.signUp("owner@x.test", "attacker-password-1");
      expect(squat.status).toBe(200);
      // A cookie like any sign-up's (N6), but not a binding for the owner's account.
      const user = await f.userRow("owner@x.test");
      const squatValue = bindingCookie(squat).split("=")[1] ?? "";
      expect(hasBinding(t.config.authSecret, squatValue, user.id)).toBe(false);
      // The squatter's request sent another link to the owner's mailbox; any of them works.
      const link = await f.confirmation("owner@x.test", 1);
      const verify = await t.confirmLink(link, binding);
      expect(verify.status).toBe(200);
      expect((await f.signIn("owner@x.test", "owner-password-12")).status).toBe(200);
      expect((await f.signIn("owner@x.test", "attacker-password-1")).status).toBe(401);
      expect(await f.me(sessionCookie(verify))).toMatchObject({ isInstanceAdmin: true });
    } finally {
      await t.close();
    }
  });

  it("the normal same-browser sign-up keeps its password; the first account becomes admin on verification", async () => {
    const t = await createTestApp({ email: true });
    try {
      const f = flows(t);
      const res = await f.signUp("first@x.test", "my-own-password");
      expect(res.status).toBe(200);
      const binding = bindingCookie(res);
      expect(await f.setupRequired()).toBe(true);
      const verify = await t.confirmLink(await f.confirmation("first@x.test"), binding);
      expect(verify.status).toBe(200);
      expect(await f.setupRequired()).toBe(false);
      expect((await f.signIn("first@x.test", "my-own-password")).status).toBe(200);
      const user = await f.userRow("first@x.test");
      expect(await getAdminId(t.db)).toBe(user.id);
      expect(await f.credentialCount(user.id)).toBe(1);
    } finally {
      await t.close();
    }
  });

  it("the binding cookie is HttpOnly, SameSite=Lax and scoped to the verification path", async () => {
    const t = await createTestApp({ email: true });
    try {
      const res = await flows(t).signUp("first@x.test", "my-own-password");
      const header = res.headers.getSetCookie().find((c) => c.startsWith(SIGNUP_BINDING_COOKIE));
      expect(header).toMatch(/; HttpOnly/);
      expect(header).toMatch(/; SameSite=Lax/);
      expect(header).toMatch(/; Path=\/api\/auth\/verify-email/);
      expect(header).toMatch(/; Max-Age=86400/);
    } finally {
      await t.close();
    }
  });

  it("V4: 5 or 20 repeated sign-ups in the same browser keep the binding; the password survives confirmation", async () => {
    for (const repeats of [5, 20]) {
      const t = await createTestApp({ email: true });
      try {
        const f = flows(t);
        const email = `repeat${repeats}@x.test`;
        const send = (cookie: string) =>
          t.request("/api/auth/sign-up/email", {
            method: "POST",
            headers: jsonHeaders(cookie ? { cookie } : {}),
            body: JSON.stringify({ email, password: "my-own-password", name: "Me" }),
          });
        let cookie = bindingCookie(await send(""));
        for (let i = 0; i < repeats; i++) {
          const res = await send(cookie);
          expect(res.status).toBe(200);
          cookie = bindingCookie(res);
        }
        const res = await t.confirmLink(await f.confirmation(email), cookie);
        expect(await res.text()).toContain("Your password is unchanged");
        expect((await f.signIn(email, "my-own-password")).status).toBe(200);
      } finally {
        await t.close();
      }
    }
  });

  it("V4/N6: a new and a registered address change the cookie in the same way, whatever it held", async () => {
    const t = await createTestApp({ email: true });
    try {
      const f = flows(t);
      await f.signUp("registered@x.test", "registered-pw-1");
      const junk = () => randomBytes(32).toString("base64url");
      const send = (email: string, cookie: string) =>
        t.request("/api/auth/sign-up/email", {
          method: "POST",
          headers: jsonHeaders(cookie ? { cookie: `${SIGNUP_BINDING_COOKIE}=${cookie}` } : {}),
          body: JSON.stringify({ email, password: "some-password-1", name: "X" }),
        });
      const entries = (res: Response) =>
        (bindingCookie(res).split("=")[1] ?? "").split(".").filter(Boolean);
      const realOne = entries(await send("real-one@x.test", "")).join(".");
      const validDecoy = entries(await send("registered@x.test", "")).at(-1) ?? "";
      const starts: Record<string, string> = {
        empty: "",
        "one real binding": realOne,
        "five junk entries": [junk(), junk(), junk(), junk(), junk()].join("."),
        "four junk and a valid decoy": [junk(), junk(), validDecoy, junk(), junk()].join("."),
      };
      let n = 0;
      for (const [label, start] of Object.entries(starts)) {
        const before = start ? start.split(".") : [];
        const shape = (res: Response) => {
          expect(res.status).toBe(200);
          const after = entries(res);
          const kept = after.slice(0, -1);
          const dropped = before.findIndex((entry) => !kept.includes(entry));
          const headers = res.headers
            .getSetCookie()
            .filter((c) => c.startsWith(SIGNUP_BINDING_COOKIE))
            .map((c) => c.replace(/=[^;]*/, "=…"));
          return {
            count: after.length,
            dropped,
            keptInOrder: kept.every(
              (entry, i) => entry === before.filter((_, j) => j !== dropped)[i],
            ),
            newEntryShape: /^[A-Za-z0-9_-]{43}$/.test(after.at(-1) ?? ""),
            headers,
          };
        };
        const fresh = shape(await send(`fresh-${n++}@x.test`, start));
        const known = shape(await send("registered@x.test", start));
        expect(known, label).toEqual(fresh);
        expect(fresh.headers, label).toHaveLength(1);
        expect(fresh.keptInOrder, label).toBe(true);
        expect(fresh.count, label).toBe(Math.min(before.length + 1, 5));
      }
    } finally {
      await t.close();
    }
  });

  it("V4: every 200 sign-up carries the binding cookie", async () => {
    const t = await createTestApp({ email: true });
    try {
      const f = flows(t);
      const verified = await f.signUp("verified@x.test", "verified-pw-1");
      await t.confirmLink(await f.confirmation("verified@x.test"), bindingCookie(verified));
      await f.signUp("pending@x.test", "pending-pw-1");
      for (const email of ["new@x.test", "pending@x.test", "verified@x.test", "new@x.test"]) {
        const res = await f.signUp(email, "another-pw-1");
        expect(res.status, email).toBe(200);
        expect(bindingCookie(res), email).toMatch(/^overmark\.signup_browser=[A-Za-z0-9_.-]+$/);
      }
    } finally {
      await t.close();
    }
  });

  it("opening the link in another browser verifies but removes the earlier password and every session", async () => {
    // An account created while email was off has a password and sessions but no proof.
    const off = await createTestApp({ openSignup: true });
    const t = off.rebuild({ email: true });
    try {
      const f = flows(t);
      const old = await off.user("later@x.test");
      // Sign-up and sign-in each left a session.
      expect(await f.sessionCount(old.userId)).toBe(2);
      await t.request("/api/auth/send-verification-email", {
        method: "POST",
        headers: jsonHeaders(),
        body: JSON.stringify({ email: "later@x.test" }),
      });
      const verify = await t.confirmLink(await f.confirmation("later@x.test"));
      expect(verify.status).toBe(200);
      expect(await f.credentialCount(old.userId)).toBe(0);
      // The old session is gone; the one Better Auth just created for the clicker remains.
      const stale = await t.request("/api/auth/get-session", { headers: { cookie: old.cookie } });
      expect(await stale.json()).toBeNull();
      expect(await f.sessionCount(old.userId)).toBe(1);
    } finally {
      await off.close();
    }
  });

  it("a repeated sign-up after verification changes nothing and sends nothing", async () => {
    const t = await createTestApp({ email: true });
    try {
      const f = flows(t);
      const res = await f.signUp("done@x.test", "my-own-password");
      await t.confirmLink(await f.confirmation("done@x.test"), bindingCookie(res));
      const before = f.mailer.sent.length;
      expect((await f.signUp("done@x.test", "attacker-password-1")).status).toBe(200);
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(f.mailer.sent.length).toBe(before);
      expect((await f.signIn("done@x.test", "my-own-password")).status).toBe(200);
      expect((await f.signIn("done@x.test", "attacker-password-1")).status).toBe(401);
    } finally {
      await t.close();
    }
  });
});

describe.skipIf(!reachable)("C1: instance admin claim with email on", () => {
  it("an unverified first account does not claim; the first verified one does (no pin)", async () => {
    const t = await createTestApp({ email: true });
    try {
      const f = flows(t);
      await f.signUp("early@x.test", "early-password-1");
      expect(await getAdminId(t.db)).toBeNull();
      // Before an admin exists anyone may still sign up; the second person verifies first.
      const second = await f.signUp("second@x.test", "second-password");
      await t.confirmLink(await f.confirmation("second@x.test"), bindingCookie(second));
      expect(await getAdminId(t.db)).toBe((await f.userRow("second@x.test")).id);
    } finally {
      await t.close();
    }
  });

  it("with a pin, a verified account with another address never claims", async () => {
    const t = await createTestApp({ email: true, env: { INSTANCE_ADMIN_EMAIL: "boss@x.test" } });
    try {
      await t.db.insert(schema.user).values({
        id: "someone",
        name: "Someone",
        email: "someone@x.test",
        emailVerified: true,
      });
      const { claimAdmin } = await import("../services/instance");
      expect(await claimAdmin(t.db, t.config, { emailEnabled: true })).toBeNull();
      await t.db.insert(schema.user).values({
        id: "boss",
        name: "Boss",
        email: "boss@x.test",
        emailVerified: false,
      });
      expect(await claimAdmin(t.db, t.config, { emailEnabled: true })).toBeNull();
      await t.db.update(schema.user).set({ emailVerified: true }).where(eq(schema.user.id, "boss"));
      expect(await claimAdmin(t.db, t.config, { emailEnabled: true })).toBe("boss");
    } finally {
      await t.close();
    }
  });

  it("with email off the first sign-up claims at once, as before", async () => {
    const t = await createTestApp();
    try {
      const first = await t.user("first@x.test");
      expect(await getAdminId(t.db)).toBe(first.userId);
    } finally {
      await t.close();
    }
  });
});
