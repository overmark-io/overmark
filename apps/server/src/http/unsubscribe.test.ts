import { schema } from "@overmark/db";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createUnsubscribeToken } from "../notifications/unsubscribe";
import { TEST_ORIGIN } from "../test/harness";
import { createNotifyWorld, endlessBody, type NotifyWorld } from "../test/notify";
import { postComment, seedComments } from "../test/world";
import { databaseReachable } from "../test-db";

const reachable = await databaseReachable();

// Notifications design §3.4 and §10.2 N9.

describe.skipIf(!reachable)("unsubscribe (N9)", () => {
  let w: NotifyWorld;
  const token = (type: "user" | "guest", id: string) =>
    createUnsubscribeToken(w.t.config.authSecret, { type, id });
  const allRow = (userId: string) =>
    w.t.db
      .select()
      .from(schema.notificationPreference)
      .where(eq(schema.notificationPreference.userId, userId));

  beforeAll(async () => {
    w = await createNotifyWorld();
  });
  afterAll(() => w?.t.close());

  it("GET shows the page with a masked address and changes nothing", async () => {
    const res = await w.t.request(`/unsubscribe?token=${token("user", w.users.owner.userId)}`);
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain("Stop notification emails?");
    expect(html).toContain("o•••@x.test");
    expect(html).not.toContain("owner@x.test");
    expect(html).toContain("Choose which emails instead");
    expect(res.headers.get("x-frame-options")).toBe("DENY");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await allRow(w.users.owner.userId)).toEqual([]);
  });

  it("a bad token is 400 for GET and POST", async () => {
    expect((await w.t.request("/unsubscribe?token=ou1.x.y")).status).toBe(400);
    const post = await w.t.request("/unsubscribe?token=nope", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: "List-Unsubscribe=One-Click",
    });
    expect(post.status).toBe(400);
  });

  it("our page's form POST (same origin) sets all = false; idempotent", async () => {
    const t = token("user", w.users.owner.userId);
    for (let i = 0; i < 2; i++) {
      const res = await w.t.request(`/unsubscribe?token=${t}`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded", origin: TEST_ORIGIN },
        body: "confirm=1",
      });
      expect(res.status).toBe(200);
      expect(await res.text()).toContain("You&#39;re unsubscribed");
    }
    expect((await allRow(w.users.owner.userId)).map((r) => [r.event, r.enabled])).toEqual([
      ["all", false],
    ]);
  });

  it("a form POST from another origin without the one-click body is refused", async () => {
    const res = await w.t.request(`/unsubscribe?token=${token("user", w.users.mod.userId)}`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", origin: "https://evil.test" },
      body: "confirm=1",
    });
    expect(res.status).toBe(403);
    expect(await allRow(w.users.mod.userId)).toEqual([]);
  });

  it("the bare RFC 8058 one-click POST (no cookie, no Origin) works", async () => {
    const res = await w.t.request(`/unsubscribe?token=${token("user", w.users.mod.userId)}`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: "List-Unsubscribe=One-Click",
    });
    expect(res.status).toBe(200);
    expect((await allRow(w.users.mod.userId)).map((r) => r.enabled)).toEqual([false]);
  });

  it("the one-click POST as multipart/form-data works (RFC 8058 §3.1's SHOULD; review R2)", async () => {
    const body = new FormData();
    body.set("List-Unsubscribe", "One-Click");
    const res = await w.t.request(`/unsubscribe?token=${token("user", w.users.padmin.userId)}`, {
      method: "POST",
      body,
    });
    expect(res.status).toBe(200);
    expect((await allRow(w.users.padmin.userId)).map((r) => r.enabled)).toEqual([false]);
  });

  it("a body over 8 KiB is refused while reading, chunked too (review R3)", async () => {
    const sent = { bytes: 0 };
    const res = await w.t.request(`/unsubscribe?token=${token("user", w.users.orgAdmin.userId)}`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: endlessBody(sent),
      duplex: "half",
    } as RequestInit);
    expect(res.status).toBe(413);
    expect(sent.bytes).toBeLessThan(64 * 1024);
    expect(await allRow(w.users.orgAdmin.userId)).toEqual([]);
  });

  it("a guest token sets email_notify = false", async () => {
    await w.t.db
      .update(schema.projectGuest)
      .set({ email: "gina@x.test", emailVerifiedAt: new Date() })
      .where(eq(schema.projectGuest.id, w.guests.p1.id));
    const res = await w.t.request(`/unsubscribe?token=${token("guest", w.guests.p1.id)}`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: "List-Unsubscribe=One-Click",
    });
    expect(res.status).toBe(200);
    const [g] = await w.t.db
      .select({ notify: schema.projectGuest.emailNotify })
      .from(schema.projectGuest)
      .where(eq(schema.projectGuest.id, w.guests.p1.id));
    expect(g?.notify).toBe(false);
  });

  it("notification emails carry the headers; invites, verify, reset and magic do not", async () => {
    await w.t.db.delete(schema.notificationPreference);
    await seedComments(w);
    await w.flush();
    await postComment(w, w.users.rep, w.P1, { body: "Hello", url: "https://shop.test/h" });
    const mails = await w.flush();
    expect(mails.length).toBeGreaterThan(0);
    for (const m of mails) {
      expect(m.headers["List-Unsubscribe"]).toMatch(
        /^<http:\/\/localhost:3100\/unsubscribe\?token=ou1\./,
      );
      expect(m.headers["List-Unsubscribe-Post"]).toBe("List-Unsubscribe=One-Click");
      expect(m.headers["List-Id"]).toBe(`"Shop" <${w.P1}.notifications.localhost>`);
    }
    w.sent.length = 0;
    const mailer = w.t.mailer;
    for (const message of [
      { template: "verify-email", payload: { url: "https://x.test/v" } },
      { template: "reset-password", payload: { url: "https://x.test/r" } },
      { template: "magic-link", payload: { url: "https://x.test/m", expiresInMinutes: 10 } },
      {
        template: "organization-invite",
        payload: {
          inviterName: null,
          organizationName: "Org One",
          role: "admin",
          url: "https://x.test/i",
          expiresAt: new Date().toISOString(),
        },
      },
    ] as const) {
      await mailer.send({ ...message, to: "someone@x.test", organizationId: w.O1 } as never);
    }
    const sent = await w.flush();
    expect(sent).toHaveLength(4);
    for (const m of sent) {
      expect(m.headers["List-Unsubscribe"]).toBeUndefined();
      expect(m.text).not.toContain("Unsubscribe");
    }
  });
});
