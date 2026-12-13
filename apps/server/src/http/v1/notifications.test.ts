import { schema } from "@overmark/db";
import type { NotificationSettings } from "@overmark/shared";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createNotifyWorld, type NotifyWorld } from "../../test/notify";
import { createWorld, type World } from "../../test/world";
import { databaseReachable } from "../../test-db";

const reachable = await databaseReachable();

// Notifications design §3.2 and §10.2 N10: the preferences API.

describe.skipIf(!reachable)("/me/notifications (N10)", () => {
  let w: NotifyWorld;

  beforeAll(async () => {
    w = await createNotifyWorld();
  });
  afterAll(() => w?.t.close());

  const get = async (u: Parameters<World["call"]>[0]) => {
    const res = await w.call(u, "GET", "/me/notifications");
    expect(res.status).toBe(200);
    return (await res.json()) as NotificationSettings;
  };

  it("defaults: everything on; projects where the user is staff by membership", async () => {
    const owner = await get(w.users.owner);
    expect(owner).toMatchObject({
      emailEnabled: true,
      email: "owner@x.test",
      all: true,
      events: { new_comment: true, reply: true, mention: true, assigned: true, resolved: true },
    });
    expect(owner.projects.map((p) => p.name)).toEqual(["Blog", "Shop"]);
    expect(owner.projects[0]).toMatchObject({
      organizationName: "Org One",
      newComments: true,
      inherited: true,
    });
    expect((await get(w.users.mod)).projects.map((p) => p.id)).toEqual([w.P1]);
    expect((await get(w.users.rep)).projects).toEqual([]);
    // The instance admin is listed only where they hold a membership.
    expect((await get(w.users.root)).projects).toEqual([]);
  });

  it("writes only differences; the default value deletes the row", async () => {
    let res = await w.call(w.users.owner, "PUT", "/me/notifications", {
      all: false,
      events: { reply: false, mention: true },
      projects: [{ projectId: w.P1, newComments: false }],
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as NotificationSettings;
    expect(body.all).toBe(false);
    expect(body.events.reply).toBe(false);
    expect(body.projects.find((p) => p.id === w.P1)).toMatchObject({
      newComments: false,
      inherited: false,
    });
    const rows = await w.t.db
      .select()
      .from(schema.notificationPreference)
      .where(eq(schema.notificationPreference.userId, w.users.owner.userId));
    expect(rows.map((r) => `${r.event}:${r.projectId ?? "-"}:${r.enabled}`).sort()).toEqual(
      ["all:-:false", "reply:-:false", `new_comment:${w.P1}:false`].sort(),
    );
    res = await w.call(w.users.owner, "PUT", "/me/notifications", {
      all: true,
      events: { reply: true },
      projects: [{ projectId: w.P1, newComments: null }],
    });
    expect(res.status).toBe(200);
    expect(
      await w.t.db
        .select()
        .from(schema.notificationPreference)
        .where(eq(schema.notificationPreference.userId, w.users.owner.userId)),
    ).toEqual([]);
  });

  it("guests, widget tokens and API keys are 403; anonymous 401", async () => {
    expect((await w.call(w.guests.p1.token, "GET", "/me/notifications")).status).toBe(403);
    expect((await w.call(w.keys.rw, "GET", "/me/notifications")).status).toBe(403);
    expect((await w.call(w.keys.rw, "PUT", "/me/notifications", { all: false })).status).toBe(403);
    expect((await w.call(null, "GET", "/me/notifications")).status).toBe(401);
  });

  it("a project the user is not staff on is 400 with details.projects", async () => {
    const res = await w.call(w.users.rep, "PUT", "/me/notifications", {
      projects: [{ projectId: w.P1, newComments: false }],
    });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: { details: unknown } }).error.details).toEqual({
      projects: [w.P1],
    });
    const other = await w.call(w.users.owner, "PUT", "/me/notifications", {
      projects: [{ projectId: w.X1, newComments: true }],
    });
    expect(other.status).toBe(400);
    // The instance admin's role does not make them staff here.
    const root = await w.call(w.users.root, "PUT", "/me/notifications", {
      projects: [{ projectId: w.P1, newComments: true }],
    });
    expect(root.status).toBe(400);
  });

  it("validates the body strictly and needs the dashboard's Origin for cookies", async () => {
    expect(
      (await w.call(w.users.owner, "PUT", "/me/notifications", { events: { all: false } })).status,
    ).toBe(400);
    const csrf = await w.t.request("/api/v1/me/notifications", {
      method: "PUT",
      headers: { cookie: w.users.owner.cookie, "content-type": "application/json" },
      body: JSON.stringify({ all: false }),
    });
    expect(csrf.status).toBe(403);
  });

  it("recheck: a removal committed while the PUT waits on the project row → 400", async () => {
    // Hold the project row as a settings change does (FOR UPDATE), remove the moderator, then
    // let the PUT through: it must see the removal.
    let release!: () => void;
    const held = new Promise<void>((r) => {
      release = r;
    });
    const lock = w.t.db.$client.begin(async (sql) => {
      await sql`select 1 from project where id = ${w.P1} for update`;
      await held;
      await sql`delete from project_member where project_id = ${w.P1} and user_id = ${w.users.mod.userId}`;
    });
    await new Promise((r) => setTimeout(r, 30));
    const put = w.call(w.users.mod, "PUT", "/me/notifications", {
      projects: [{ projectId: w.P1, newComments: false }],
    });
    await new Promise((r) => setTimeout(r, 50));
    release();
    await lock;
    const res = await put;
    expect(res.status).toBe(400);
  });

  it("with email off the settings say so", async () => {
    const off = await createWorld();
    try {
      const res = await off.call(off.users.owner, "GET", "/me/notifications");
      expect(((await res.json()) as NotificationSettings).emailEnabled).toBe(false);
    } finally {
      await off.t.close();
    }
  });
});
