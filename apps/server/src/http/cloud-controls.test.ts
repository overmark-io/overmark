import { randomUUID } from "node:crypto";
import { schema } from "@overmark/db";
import { CHECKOUT_CONSENT } from "@overmark/shared";
import { eq, sql } from "drizzle-orm";
import { pino } from "pino";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { billingEnv } from "../test/cloud";
import { fakePolar, fixture, postEvent } from "../test/fake-polar";
import { jsonHeaders, type RecordingMailer, TEST_RATE_LIMITS } from "../test/harness";
import { createWorld, type World } from "../test/world";
import { databaseReachable } from "../test-db";
import { DEFAULT_RATE_LIMITS, type RateLimits } from "./rate-limit";

const reachable = await databaseReachable();
describe.skipIf(!reachable)("Cloud request limits", () => {
  let w: World;
  beforeAll(async () => {
    w = await createWorld();
    await w.t.db.update(schema.user).set({ emailVerified: true });
  });
  afterAll(() => w.t.close());

  function limit(bucket?: keyof RateLimits) {
    const { fake, polar } = fakePolar(fixture(w.O1, w.users.owner.userId));
    w.t = w.t.rebuild({
      env: billingEnv,
      email: true,
      polar,
      rateLimits: bucket
        ? { ...TEST_RATE_LIMITS, [bucket]: { ...DEFAULT_RATE_LIMITS[bucket], max: 1 } }
        : TEST_RATE_LIMITS,
    });
    return fake;
  }
  const magic = (email: string, ip = "192.0.2.1") =>
    w.t.request("/api/auth/sign-in/magic-link", {
      method: "POST",
      headers: jsonHeaders({ "x-forwarded-for": ip }),
      body: JSON.stringify({ email }),
    });
  async function capped(response: Response) {
    expect(response.status).toBe(429);
    expect(Number(response.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(await response.json()).toMatchObject({ error: { code: "rate_limited" } });
  }
  async function genericMagic(email: string, ip?: string) {
    const response = await magic(email, ip);
    expect(response.status).toBe(200);
    expect(response.headers.has("retry-after")).toBe(false);
    expect(response.headers.has("set-cookie")).toBe(false);
    return { type: response.headers.get("content-type"), body: await response.text() };
  }
  it("signupIpDay is shared by new sign-ups and new magic addresses, not returning users", async () => {
    limit("signupIpDay");
    expect(
      (await w.t.signUp("new@x.test", { headers: { "x-forwarded-for": "192.0.2.1" } })).status,
    ).toBe(200);
    const unknown = await genericMagic("other@x.test");
    const mail = w.t.mailer as RecordingMailer;
    expect(mail.sent.filter((m) => m.template === "magic-link")).toHaveLength(0);
    const max = DEFAULT_RATE_LIMITS.magicSignInAddress.max;
    for (let n = 0; n <= max; n++) expect(await genericMagic("OWNER@x.test")).toEqual(unknown);
    expect(mail.sent.filter((m) => m.template === "magic-link")).toHaveLength(max);
    expect(await genericMagic("Other@x.test", "192.0.2.2")).toEqual(unknown);
    expect(mail.sent.filter((m) => m.template === "magic-link")).toHaveLength(max + 1);
  });
  it("signupGlobalHour spans IPs but does not lock out existing magic sign-ins", async () => {
    limit("signupGlobalHour");
    expect((await magic("first@x.test")).status).toBe(200);
    const unknown = await genericMagic("second@x.test", "192.0.2.2");
    expect(await genericMagic("owner@x.test")).toEqual(unknown);
    expect(
      (w.t.mailer as RecordingMailer).sent.filter((m) => m.template === "magic-link"),
    ).toHaveLength(2);
    const mail = w.t.mailer as RecordingMailer;
    expect(mail.last("owner@x.test", "magic-link")).toBeDefined();
    expect(mail.last(billingEnv.INSTANCE_ADMIN_EMAIL, "signup-alert")).toBeDefined();
  });
  it("accountEmailAddress silently caps new-account mail to normalized recipients", async () => {
    limit();
    for (let i = 1; i <= 4; i++)
      expect((await magic(`newperson+${i}@x.test`, `192.0.2.${i}`)).status).toBe(200);
    expect((w.t.mailer as RecordingMailer).sent).toHaveLength(
      DEFAULT_RATE_LIMITS.accountEmailAddress.max,
    );
  });
  it("magicSignInAddress has a larger independent daily allowance", async () => {
    limit();
    const max = DEFAULT_RATE_LIMITS.magicSignInAddress.max;
    for (let i = 0; i <= max; i++) expect((await magic("owner@x.test")).status).toBe(200);
    expect(max).toBeGreaterThan(3);
    expect((w.t.mailer as RecordingMailer).sent).toHaveLength(max);
    expect((await magic("xowner@x.test")).status).toBe(200);
    expect((w.t.mailer as RecordingMailer).sent).toHaveLength(max + 1);
  });
  it("orgCreateUser counts by creator; a fourth unpaid organization is refused independently", async () => {
    limit("orgCreateUser");
    const make = (user = w.users.owner) =>
      w.call(user, "POST", "/organizations", { name: "Another" });
    expect((await make()).status).toBe(201);
    await capped(await make());
    expect((await make(w.users.stranger)).status).toBe(201);
    limit();
    expect((await make()).status).toBe(201);
    const fourth = await make();
    expect(fourth.status).toBe(402);
    expect(await fourth.json()).toMatchObject({
      error: { details: { limit: "unpaidOrganizations", used: 3, max: 3 } },
    });
  });
  it("inviteEmailsTrial counts emails across projects of the same trial, not copyable links", async () => {
    limit("inviteEmailsTrial");
    const invite = (project: string, email: string) =>
      w.call(w.users.owner, "POST", `/projects/${project}/invites`, {
        type: "email",
        email,
        role: "reporter",
      });
    expect((await invite(w.P1, "one@x.test")).status).toBe(201);
    await capped(await invite(w.P2, "two@x.test"));
    expect(
      (
        await w.call(w.users.owner, "POST", `/projects/${w.P2}/invites`, {
          type: "link",
          role: "reporter",
        })
      ).status,
    ).toBe(201);
    expect((w.t.mailer as RecordingMailer).sent).toHaveLength(1);
  });
  it("exportOrg caps repeated exports while another organization can export", async () => {
    limit("exportOrg");
    const download = () => w.call(w.users.owner, "GET", `/organizations/${w.O1}/export`);
    expect(await (await download()).json()).toMatchObject({ organization: { id: w.O1 } });
    await capped(await download());
    expect(
      await (await w.call(w.users.xowner, "GET", `/organizations/${w.O2}/export`)).json(),
    ).toMatchObject({ organization: { id: w.O2 } });
  });
  it.each([
    "billingCheckout",
    "billingPlan",
    "billingPortal",
    "billingLookup",
    "billingWebhookIp",
  ] as const)("%s charges the registered route", async (bucket) => {
    const fake = limit(bucket);
    const path = `/organizations/${w.O1}/billing`;
    const post = (action: string, body?: unknown) =>
      w.call(w.users.owner, "POST", `${path}/${action}`, body);
    const send = () => {
      switch (bucket) {
        case "billingCheckout":
          return post("checkout", { plan: "studio", interval: "month", consent: CHECKOUT_CONSENT });
        case "billingPlan":
          return post("plan", { plan: "agency", interval: "year" });
        case "billingPortal":
          return post("portal");
        case "billingLookup":
          return w.call(w.users.owner, "GET", `${path}?checkout_id=${randomUUID()}`);
        case "billingWebhookIp":
          return postEvent(w.t, fake.sub, randomUUID(), "unrelated");
      }
    };
    expect((await send()).status).toBe(
      {
        billingCheckout: 200,
        billingPlan: 409,
        billingPortal: 403,
        billingLookup: 200,
        billingWebhookIp: 202,
      }[bucket],
    );
    await capped(await send());
  });
});

describe.skipIf(!reachable)("Cloud administration", () => {
  it("requires a fresh admin cookie, validates the note, changes access and audits the adjustment", async () => {
    const w = await createWorld({ env: billingEnv });
    try {
      const { root, owner } = w.users;
      const path = `/instance/organizations/${w.O1}/billing`;
      const note = "Support request";
      const suspend = { action: "suspend", note };
      expect((await w.call(owner, "PATCH", path, suspend)).status).toBe(403);
      expect((await w.call(root, "PATCH", path, suspend)).status).toBe(403);
      await w.t.db
        .update(schema.user)
        .set({ twoFactorEnabled: true })
        .where(eq(schema.user.id, root.userId));
      await w.t.db
        .update(schema.session)
        .set({ twoFactorVerified: true })
        .where(eq(schema.session.userId, root.userId));
      expect(await (await w.call(root.bearer, "PATCH", path, suspend)).json()).toMatchObject({
        error: { code: "fresh_session_required" },
      });
      expect((await w.call(root, "PATCH", path, { ...suspend, note: "  " })).status).toBe(400);
      expect((await w.call(root, "PATCH", path, suspend)).status).toBe(204);
      const access = async () =>
        (await w.call(owner, "GET", `/organizations/${w.O1}/access`)).json();
      expect(await access()).toMatchObject({ access: "read_only", reason: "suspended" });
      expect((await w.call(root, "PATCH", path, { action: "resume", note })).status).toBe(204);
      expect(await access()).toMatchObject({ access: "full" });
      expect(
        await w.t.db
          .select()
          .from(schema.auditLog)
          .where(eq(schema.auditLog.action, "instance.billing.suspend")),
      ).toMatchObject([
        { via: "instance", actorId: root.userId, organizationId: w.O1, meta: { note } },
      ]);
      await w.t.db
        .update(schema.session)
        .set({ createdAt: new Date(Date.now() - 16 * 60000) })
        .where(eq(schema.session.userId, root.userId));
      expect(await (await w.call(root, "PATCH", path, suspend)).json()).toMatchObject({
        error: { code: "fresh_session_required" },
      });
    } finally {
      await w.t.close();
    }
  });
  it("warns with the organization and SQLSTATE only when a cursor fails after response headers", async () => {
    const logs: string[] = [];
    const logger = pino(
      { level: "warn" },
      {
        write: (line) => {
          logs.push(line);
        },
      },
    );
    const w = await createWorld({ logger });
    try {
      await w.t.db.execute(sql`alter table project_guest rename column email to unavailable`);
      const response = await w.call(w.users.owner, "GET", `/organizations/${w.O1}/export`);
      expect(response.status).toBe(200);
      const text = await response.text();
      expect(text).toContain('"guests":[');
      expect(() => JSON.parse(text)).toThrow();
      expect(logs.map((line) => JSON.parse(line))).toContainEqual(
        expect.objectContaining({ level: 40, orgId: w.O1, code: "42703" }),
      );
      expect(logs.join("")).not.toMatch(/owner@|select g\.|project_guest/);
    } finally {
      await w.t.close();
    }
  });
});
