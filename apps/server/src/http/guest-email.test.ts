import { schema } from "@overmark/db";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { billingEnv } from "../test/cloud";
import { TEST_ORIGIN, TEST_RATE_LIMITS } from "../test/harness";
import { createNotifyWorld, endlessBody, type NotifyWorld } from "../test/notify";
import { createWorld, publicKeyOf, seedComments, widgetCall } from "../test/world";
import { databaseReachable } from "../test-db";

const reachable = await databaseReachable();

// Notifications design §4.2 and §10.2 N11: the guest email steps.

const form = (fields: Record<string, string>, origin: string | null = TEST_ORIGIN) => ({
  method: "POST",
  headers: {
    "content-type": "application/x-www-form-urlencoded",
    ...(origin ? { origin } : {}),
  },
  body: new URLSearchParams(fields).toString(),
});

describe.skipIf(!reachable)("guest email (N11)", () => {
  let w: NotifyWorld;
  let pk: string;

  beforeAll(async () => {
    w = await createNotifyWorld();
    await seedComments(w);
    pk = await publicKeyOf(w, w.P1);
    await w.flush();
    w.sent.length = 0;
  });
  afterAll(() => w?.t.close());
  beforeEach(async () => {
    await w.t.db
      .update(schema.projectGuest)
      .set({ email: null, emailVerifiedAt: null, revokedAt: null })
      .where(eq(schema.projectGuest.id, w.guests.p1.id));
  });

  const link = async (token = w.guests.p1.token) => {
    const res = await widgetCall(w, pk, "https://shop.test", token, "POST", "/guest/email-link");
    return res;
  };
  const code = async () => {
    const res = await link();
    expect(res.status).toBe(201);
    const { url } = (await res.json()) as { url: string };
    expect(url).toMatch(/^http:\/\/localhost:3100\/guest\/email\?code=omx_/);
    return new URL(url).searchParams.get("code") as string;
  };

  it("the link is for guests only", async () => {
    expect((await link(w.users.rep.bearer)).status).toBe(403);
    expect((await link("omg_nope")).status).toBe(401);
  });

  it("GET shows the form and does not use the code; POST uses it once", async () => {
    const c = await code();
    for (let i = 0; i < 2; i++) {
      const page = await w.t.request(`/guest/email?code=${c}`);
      expect(page.status).toBe(200);
      const html = await page.text();
      expect(html).toContain("Get email updates");
      expect(html).toContain("<strong>Gina</strong>");
      expect(html).toContain("Shop");
    }
    const first = await w.t.request("/guest/email", form({ code: c, email: "gina@x.test" }));
    expect(first.status).toBe(200);
    expect(await first.text()).toContain("Check your inbox");
    const second = await w.t.request("/guest/email", form({ code: c, email: "gina@x.test" }));
    expect(second.status).toBe(400);
    expect(await second.text()).toContain("This link doesn&#39;t work");
  });

  it("the confirmation email arrives; GET doesn't confirm, POST does; only the owner export exposes the address", async () => {
    const c = await code();
    await w.t.request("/guest/email", form({ code: c, email: "gina@x.test" }));
    const [mail] = await w.flush();
    expect(mail?.to).toBe("gina@x.test");
    expect(mail?.subject).toBe("Confirm your email for updates on Shop");
    expect(mail?.text).toContain("Gina");
    expect(mail?.headers["List-Unsubscribe"]).toBeUndefined();
    const url = /http:\/\/localhost:3100\/guest\/email\/confirm\?token=ome_[A-Za-z0-9_-]+/.exec(
      mail?.text ?? "",
    )?.[0];
    expect(url).toBeTruthy();
    const confirmPage = await w.t.request(url as string);
    expect(confirmPage.status).toBe(200);
    const [before] = await w.t.db
      .select({ email: schema.projectGuest.email })
      .from(schema.projectGuest)
      .where(eq(schema.projectGuest.id, w.guests.p1.id));
    expect(before?.email).toBeNull();
    const token = new URL(url as string).searchParams.get("token") as string;
    const done = await w.t.request("/guest/email/confirm", form({ token }));
    expect(done.status).toBe(200);
    expect(await done.text()).toContain("g•••@x.test");
    const [after] = await w.t.db
      .select({
        email: schema.projectGuest.email,
        verified: schema.projectGuest.emailVerifiedAt,
        notify: schema.projectGuest.emailNotify,
      })
      .from(schema.projectGuest)
      .where(eq(schema.projectGuest.id, w.guests.p1.id));
    expect(after?.email).toBe("gina@x.test");
    expect(after?.verified).not.toBeNull();
    expect(after?.notify).toBe(true);
    // Used once.
    expect((await w.t.request("/guest/email/confirm", form({ token }))).status).toBe(400);
    const response = await w.call(w.users.owner, "GET", `/organizations/${w.O1}/export`);
    expect(await response.json()).toMatchObject({
      guests: expect.arrayContaining([
        expect.objectContaining({ id: w.guests.p1.id, email: "gina@x.test" }),
      ]),
    });
    // Never in ordinary API responses.
    for (const res of [
      await w.call(w.users.owner, "GET", `/projects/${w.P1}/members`),
      await widgetCall(w, pk, "https://shop.test", w.guests.p1.token, "POST", "/session", {}),
      await w.call(w.users.owner, "GET", `/projects/${w.P1}/people`),
    ]) {
      expect(await res.text()).not.toContain("gina@x.test");
    }
  });

  it("both form POSTs render an HTML read-only error without consuming a code or confirming", async () => {
    const c = await code();
    const email = "readonly@x.test";
    expect((await w.t.request("/guest/email", form({ code: await code(), email }))).status).toBe(
      200,
    );
    const [mail] = await w.flush();
    const token = /token=(ome_[A-Za-z0-9_-]+)/.exec(mail?.text ?? "")?.[1];
    if (!token) throw new Error("missing confirmation");
    await w.t.db
      .insert(schema.organizationBilling)
      .values({ organizationId: w.O1, status: "ended", endedAt: new Date() });
    const t = w.t.rebuild({ env: billingEnv });
    for (const res of [
      await t.request("/guest/email", form({ code: c, email })),
      await t.request("/guest/email/confirm", form({ token })),
    ]) {
      expect(res.status).toBe(402);
      expect(res.headers.get("content-type")).toMatch(/^text\/html/);
      expect(await res.text()).toContain(
        "This organization is read-only. Check billing with its owner.",
      );
    }
    expect(await w.flush()).toEqual([]);
    expect((await t.request(`/guest/email?code=${c}`)).status).toBe(200);
    expect((await t.request(`/guest/email/confirm?token=${token}`)).status).toBe(200);
    await w.t.db
      .delete(schema.organizationBilling)
      .where(eq(schema.organizationBilling.organizationId, w.O1));
  });
  it("refuses foreign origins, bad addresses, expired codes and revoked guests", async () => {
    const c = await code();
    expect(
      (await w.t.request("/guest/email", form({ code: c, email: "a@x.test" }, null))).status,
    ).toBe(403);
    expect(
      (await w.t.request("/guest/email", form({ code: c, email: "a@x.test" }, "https://evil.test")))
        .status,
    ).toBe(403);
    const bad = await w.t.request("/guest/email", form({ code: c, email: "not an address" }));
    expect(bad.status).toBe(400);
    expect(await bad.text()).toContain("Enter an email address");
    // The code still works after a bad address.
    expect((await w.t.request(`/guest/email?code=${c}`)).status).toBe(200);
    await w.t.db.execute(
      sql`update guest_email_request set expires_at = now() - interval '1 minute'`,
    );
    expect((await w.t.request(`/guest/email?code=${c}`)).status).toBe(400);
    const c2 = await code();
    await w.t.db
      .update(schema.projectGuest)
      .set({ revokedAt: new Date() })
      .where(eq(schema.projectGuest.id, w.guests.p1.id));
    expect((await w.t.request(`/guest/email?code=${c2}`)).status).toBe(400);
    expect((await w.t.request("/guest/email", form({ code: c2, email: "a@x.test" }))).status).toBe(
      400,
    );
  });

  it("confirming one address ends the guest's other confirmation links (review R8)", async () => {
    const tokenFor = async (email: string) => {
      w.sent.length = 0;
      await w.t.request("/guest/email", form({ code: await code(), email }));
      const [mail] = await w.flush();
      const url = /http:\/\/localhost:3100\/guest\/email\/confirm\?token=ome_[A-Za-z0-9_-]+/.exec(
        mail?.text ?? "",
      )?.[0];
      return new URL(url as string).searchParams.get("token") as string;
    };
    const older = await tokenFor("old@x.test");
    const newer = await tokenFor("new@x.test");
    expect((await w.t.request("/guest/email/confirm", form({ token: newer }))).status).toBe(200);
    expect((await w.t.request("/guest/email/confirm", form({ token: older }))).status).toBe(400);
    const [g] = await w.t.db
      .select({ email: schema.projectGuest.email })
      .from(schema.projectGuest)
      .where(eq(schema.projectGuest.id, w.guests.p1.id));
    expect(g?.email).toBe("new@x.test");
  });

  it("bodies over 8 KiB are refused while reading, chunked too (review R3)", async () => {
    for (const path of ["/guest/email", "/guest/email/confirm"]) {
      const sent = { bytes: 0 };
      const res = await w.t.request(path, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded", origin: TEST_ORIGIN },
        body: endlessBody(sent, "x="),
        duplex: "half",
      } as RequestInit);
      expect(res.status).toBe(413);
      expect(sent.bytes).toBeLessThan(64 * 1024);
    }
  });

  it("an expired confirmation does not confirm", async () => {
    const c = await code();
    await w.t.request("/guest/email", form({ code: c, email: "late@x.test" }));
    const [mail] = await w.flush();
    const token = /token=(ome_[A-Za-z0-9_-]+)/.exec(mail?.text ?? "")?.[1] as string;
    await w.t.db.execute(
      sql`update guest_email_request set expires_at = now() - interval '1 minute' where kind = 'confirm'`,
    );
    expect((await w.t.request(`/guest/email/confirm?token=${token}`)).status).toBe(400);
    expect((await w.t.request("/guest/email/confirm", form({ token }))).status).toBe(400);
  });

  it("rate limits: per guest and per address hash (case-insensitive)", async () => {
    const limited = w.t.rebuild({
      rateLimits: {
        ...TEST_RATE_LIMITS,
        guestEmailLink: { max: 2, windowMs: 60_000 },
        guestEmailAddress: { max: 1, windowMs: 60_000 },
      },
    });
    const call = () =>
      limited.request(`/api/v1/w/${pk}/guest/email-link`, {
        method: "POST",
        headers: { origin: "https://shop.test", authorization: `Bearer ${w.guests.p1.token}` },
      });
    expect((await call()).status).toBe(201);
    const second = await call();
    expect(second.status).toBe(201);
    const c1 = new URL(((await second.json()) as { url: string }).url).searchParams.get("code");
    expect((await call()).status).toBe(429);
    const ok = await limited.request(
      "/guest/email",
      form({ code: c1 as string, email: "Same@x.test" }),
    );
    expect(ok.status).toBe(200);
    // Another code, the same address in other case: the per-address limit answers 429.
    const c2 = await code();
    const again = await limited.request("/guest/email", form({ code: c2, email: "same@X.test" }));
    expect(again.status).toBe(429);
  });
});

describe.skipIf(!reachable)("guest email with email off", () => {
  it("the page explains and the link still works", async () => {
    const w = await createWorld();
    try {
      await seedComments(w);
      const pk = await publicKeyOf(w, w.P1);
      const res = await widgetCall(
        w,
        pk,
        "https://shop.test",
        w.guests.p1.token,
        "POST",
        "/guest/email-link",
      );
      expect(res.status).toBe(201);
      const url = ((await res.json()) as { url: string }).url;
      const page = await w.t.request(url);
      const html = await page.text();
      expect(html).toContain("This Overmark instance doesn&#39;t send email.");
      expect(html).not.toContain("Send confirmation link");
    } finally {
      await w.t.close();
    }
  });
});
