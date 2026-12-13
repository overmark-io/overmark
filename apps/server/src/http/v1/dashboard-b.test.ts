import { schema } from "@overmark/db";
import type {
  InstanceUserLookup,
  ProjectMembersResponse,
  WidgetInstall,
} from "@overmark/shared/types";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createOriginNotes,
  EVICT_INTERVAL_S,
  INSTALLS_CAP,
  recordOrigin,
} from "../../services/installs";
import { TEST_ORIGIN } from "../../test/harness";
import { insertInvite, waitFor } from "../../test/helpers";
import { createWorld, publicKeyOf, type World, widgetCall } from "../../test/world";
import { databaseReachable } from "../../test-db";

// Dashboard design part B server additions: SA5 (`manageable` on project members), SA6 (the
// instance admin's user lookup) and SA7 (where the widget was seen). Each route is tried with
// the lowest role that passes, the role just below, anonymous, and another organization's owner
// and API key.

const reachable = await databaseReachable();

const json = async <T>(res: Response) => (await res.json()) as T;
const code = async (res: Response) =>
  ((await res.json()) as { error: { code: string } }).error.code;

describe.skipIf(!reachable)("dashboard part B server additions", () => {
  let w: World;
  let padmin2: Awaited<ReturnType<World["t"]["user"]>>;

  beforeAll(async () => {
    w = await createWorld();
    // A second project admin on P1, so a project admin's view of a peer is covered.
    padmin2 = await w.t.user("padmin2@x.test", "Second Project Admin");
    await w.t.db
      .insert(schema.projectMember)
      .values({ projectId: w.P1, userId: padmin2.userId, role: "admin" });
    await w.t.db
      .update(schema.project)
      .set({ allowedDomains: ["shop.test"] })
      .where(eq(schema.project.id, w.P1));
  }, 60_000);
  afterAll(() => w?.t.close());

  describe("SA5: manageable on GET /projects/:id/members", () => {
    const rows = async (u: Parameters<World["call"]>[0]) => {
      const res = await w.call(u, "GET", `/projects/${w.P1}/members`);
      expect(res.status).toBe(200);
      return json<ProjectMembersResponse>(res);
    };

    it("a project admin (the lowest role that passes): peers and lower roles, never their own row", async () => {
      const body = await rows(w.users.padmin);
      const by = Object.fromEntries(body.members.map((m) => [m.userId, m.manageable]));
      expect(by[w.users.padmin.userId]).toBe(false);
      expect(by[padmin2.userId]).toBe(true);
      expect(by[w.users.mod.userId]).toBe(true);
      expect(by[w.users.rep.userId]).toBe(true);
      // Guests are listed unchanged.
      expect(body.guests.map((g) => g.name)).toContain("Gina");
      expect(body.guests[0]).not.toHaveProperty("manageable");
    });

    it("an organization admin, the owner and the instance admin: every row but their own", async () => {
      for (const u of [w.users.orgAdmin, w.users.owner, w.users.root]) {
        const body = await rows(u);
        for (const m of body.members) expect(m.manageable).toBe(m.userId !== u.userId);
      }
    });

    it("equals the outcome of PATCH with the same role, for every caller and row", async () => {
      for (const caller of [w.users.padmin, padmin2, w.users.orgAdmin, w.users.root]) {
        const body = await rows(caller);
        for (const m of body.members) {
          const res = await w.call(caller, "PATCH", `/projects/${w.P1}/members/${m.userId}`, {
            role: m.role,
          });
          expect([m.userId, res.status === 200]).toEqual([m.userId, m.manageable]);
        }
      }
    });

    it("refused below project admin, anonymous, and outside the organization", async () => {
      const path = `/projects/${w.P1}/members`;
      expect((await w.call(w.users.mod, "GET", path)).status).toBe(403);
      expect((await w.call(w.users.rep, "GET", path)).status).toBe(403);
      expect((await w.call(null, "GET", path)).status).toBe(401);
      expect((await w.call(w.users.xowner, "GET", path)).status).toBe(404);
      // API keys never manage people: their own organization's key and another's.
      expect((await w.call(w.keys.rw, "GET", path)).status).toBe(403);
      expect((await w.call(w.keys.x, "GET", path)).status).toBe(404);
    });
  });

  describe("review M4: guests on GET /projects/:id/members are paged", () => {
    const page = async (u: Parameters<World["call"]>[0], query = "") => {
      const res = await w.call(u, "GET", `/projects/${w.P1}/members${query}`);
      expect(res.status).toBe(200);
      return json<ProjectMembersResponse>(res);
    };
    let added: string[] = [];

    beforeAll(async () => {
      // Five more guests with distinct last-seen times, newest last; one of them revoked.
      added = [];
      for (let i = 0; i < 5; i++) {
        const res = await w.call(null, "POST", "/invites/guest", {
          token: await insertInvite(w.t.db, {
            organizationId: w.O1,
            projectId: w.P1,
            role: "reporter",
          }),
          name: `Paged Guest ${i}`,
        });
        const id = ((await res.json()) as { guest: { id: string } }).guest.id;
        added.push(id);
        await w.t.db
          .update(schema.projectGuest)
          .set({ lastSeenAt: new Date(Date.UTC(2030, 0, 1, 0, i)) })
          .where(eq(schema.projectGuest.id, id));
      }
      await w.t.db
        .update(schema.projectGuest)
        .set({ revokedAt: new Date() })
        .where(eq(schema.projectGuest.id, added[1] as string));
    });

    it("newest last_seen_at first, limit and cursor walk every unrevoked guest once; members stay complete", async () => {
      const full = await page(w.users.padmin, "?guestLimit=100");
      expect(full.guestsNextCursor).toBeNull();
      const seen = full.guests.map((g) => g.lastSeenAt);
      expect([...seen].sort().reverse()).toEqual(seen);
      expect(full.guests.slice(0, 4).map((g) => g.id)).toEqual([
        added[4],
        added[3],
        added[2],
        added[0],
      ] as string[]);
      expect(full.guests.map((g) => g.id)).not.toContain(added[1]);

      const walked: string[] = [];
      let cursor: string | null = null;
      let first: ProjectMembersResponse | null = null;
      for (let i = 0; i < 20; i++) {
        const p: ProjectMembersResponse = await page(
          w.users.padmin,
          `?guestLimit=2${cursor ? `&guestCursor=${encodeURIComponent(cursor)}` : ""}`,
        );
        first ??= p;
        expect(p.guests.length).toBeLessThanOrEqual(2);
        // Every page carries every member (the screen reads them from page one).
        expect(p.members.map((m) => m.userId).sort()).toEqual(
          full.members.map((m) => m.userId).sort(),
        );
        walked.push(...p.guests.map((g) => g.id));
        cursor = p.guestsNextCursor;
        if (!cursor) break;
      }
      expect(walked).toEqual(full.guests.map((g) => g.id));
      expect(first?.guestsNextCursor).toEqual(expect.any(String));
      // Default page size is 50: all of these fit.
      expect((await page(w.users.padmin)).guests).toHaveLength(full.guests.length);
    });

    it("bad limits and cursors are 400; unknown keys too", async () => {
      for (const q of [
        "?guestLimit=0",
        "?guestLimit=101",
        "?guestCursor=nonsense",
        `?guestCursor=${Buffer.from("2026-99-99T00:00:00.000000Z|x").toString("base64url")}`,
        "?limit=5",
      ]) {
        const res = await w.call(w.users.padmin, "GET", `/projects/${w.P1}/members${q}`);
        expect(res.status, q).toBe(400);
      }
    });

    it("the same actors pass and fail with paging as without", async () => {
      const path = `/projects/${w.P1}/members?guestLimit=1`;
      for (const u of [w.users.padmin, padmin2, w.users.orgAdmin, w.users.owner, w.users.root]) {
        const body = await page(u, "?guestLimit=1");
        expect(body.guests).toHaveLength(1);
      }
      expect((await w.call(w.users.mod, "GET", path)).status).toBe(403);
      expect((await w.call(w.users.rep, "GET", path)).status).toBe(403);
      expect((await w.call(null, "GET", path)).status).toBe(401);
      expect((await w.call(w.users.xowner, "GET", path)).status).toBe(404);
      expect((await w.call(w.keys.rw, "GET", path)).status).toBe(403);
      expect((await w.call(w.keys.x, "GET", path)).status).toBe(404);
      expect((await w.call(w.users.rep2, "GET", path)).status).toBe(404);
    });

    afterAll(async () => {
      for (const id of added) {
        await w.t.db.delete(schema.projectGuest).where(eq(schema.projectGuest.id, id));
      }
    });
  });

  describe("SA6: POST /instance/users/lookup", () => {
    const lookup = (u: Parameters<World["call"]>[0], email: string) =>
      w.call(u, "POST", "/instance/users/lookup", { email });

    it("the instance admin finds an account by its address, in any case", async () => {
      const res = await lookup(w.users.root, "OWNER@x.test");
      expect(res.status).toBe(200);
      const body = await json<InstanceUserLookup>(res);
      expect(body.user).toEqual({
        id: w.users.owner.userId,
        name: "Owner",
        email: "owner@x.test",
        emailVerified: expect.any(Boolean),
      });
      expect(res.headers.get("cache-control")).toBe("no-store");
    });

    it("no account → 404 not_found; a malformed address → 400", async () => {
      const res = await lookup(w.users.root, "nobody-here@x.test");
      expect(res.status).toBe(404);
      expect(await code(res)).toBe("not_found");
      expect((await lookup(w.users.root, "not an email")).status).toBe(400);
      const extra = await w.call(w.users.root, "POST", "/instance/users/lookup", {
        email: "owner@x.test",
        userId: "x",
      });
      expect(extra.status).toBe(400);
    });

    it("everyone else is refused: an owner, another organization's owner, keys, anonymous", async () => {
      expect((await lookup(w.users.owner, "owner@x.test")).status).toBe(403);
      expect((await lookup(w.users.xowner, "owner@x.test")).status).toBe(403);
      expect((await lookup(w.keys.rw, "owner@x.test")).status).toBe(403);
      expect((await lookup(w.keys.x, "owner@x.test")).status).toBe(403);
      expect((await lookup(null, "owner@x.test")).status).toBe(401);
    });

    it("a cookie POST without Origin or with a foreign one → 403 csrf", async () => {
      for (const origin of [undefined, "https://evil.test"]) {
        const headers: Record<string, string> = {
          cookie: w.users.root.cookie,
          "content-type": "application/json",
        };
        if (origin) headers.origin = origin;
        const res = await w.t.request("/api/v1/instance/users/lookup", {
          method: "POST",
          headers,
          body: JSON.stringify({ email: "owner@x.test" }),
        });
        expect(res.status).toBe(403);
        expect(await code(res)).toBe("csrf");
      }
    });

    it("is rate-limited per actor (instanceLookup)", async () => {
      const t2 = w.t.rebuild({
        rateLimits: {
          ...(await import("../../test/harness")).TEST_RATE_LIMITS,
          instanceLookup: { max: 2, windowMs: 60_000 },
        },
      });
      const call = () =>
        t2.request("/api/v1/instance/users/lookup", {
          method: "POST",
          headers: {
            cookie: w.users.root.cookie,
            "content-type": "application/json",
            origin: TEST_ORIGIN,
          },
          body: JSON.stringify({ email: "owner@x.test" }),
        });
      expect((await call()).status).toBe(200);
      expect((await call()).status).toBe(200);
      const third = await call();
      expect(third.status).toBe(429);
      expect(await code(third)).toBe("rate_limited");
    });
  });

  describe("SA7: where the widget was seen", () => {
    const seen = () =>
      w.t.db
        .select()
        .from(schema.widgetOriginSeen)
        .where(eq(schema.widgetOriginSeen.projectId, w.P1));
    let pk: string;
    beforeAll(async () => {
      pk = await publicKeyOf(w, w.P1);
    });

    it("an allowed origin creates one row; a second load within 5 minutes writes nothing", async () => {
      const res = await widgetCall(w, pk, "https://shop.test", null, "GET", "/config");
      expect(res.status).toBe(200);
      const [row] = await waitFor(async () => {
        const r = await seen();
        return r.length > 0 ? r : null;
      });
      expect(row?.origin).toBe("https://shop.test");
      await w.t.db
        .update(schema.widgetOriginSeen)
        .set({ lastSeenAt: new Date("2026-01-01T00:00:00Z") })
        .where(eq(schema.widgetOriginSeen.projectId, w.P1));
      expect((await widgetCall(w, pk, "https://shop.test", null, "GET", "/config")).status).toBe(
        200,
      );
      await new Promise((r) => setTimeout(r, 150));
      const after = await seen();
      expect(after).toHaveLength(1);
      expect(after[0]?.lastSeenAt.toISOString()).toBe("2026-01-01T00:00:00.000Z");
    });

    it("a refused origin and the instance's own origin create none", async () => {
      expect((await widgetCall(w, pk, "https://evil.test", null, "GET", "/config")).status).toBe(
        403,
      );
      expect((await widgetCall(w, pk, TEST_ORIGIN, null, "GET", "/config")).status).toBe(200);
      await new Promise((r) => setTimeout(r, 150));
      expect((await seen()).map((r) => r.origin)).toEqual(["https://shop.test"]);
    });

    it("the 5-minute memory: a repeat is skipped, a later one updates last_seen_at", async () => {
      let now = 0;
      const notes = createOriginNotes(() => now);
      expect(notes.note(w.t.db, w.P2, "https://memo.test")).not.toBeNull();
      expect(notes.note(w.t.db, w.P2, "https://memo.test")).toBeNull();
      now = 5 * 60 * 1000;
      const write = notes.note(w.t.db, w.P2, "https://memo.test");
      expect(write).not.toBeNull();
      await write;
      // An origin no Origin header could carry is never written.
      expect(notes.note(w.t.db, w.P2, "x".repeat(301))).toBeNull();
    });

    it("keeps the 50 most recent origins per project; a new origin evicts at most once a minute", async () => {
      const pid = w.P2;
      const rowsOf = async () =>
        w.t.db
          .select()
          .from(schema.widgetOriginSeen)
          .where(eq(schema.widgetOriginSeen.projectId, pid));
      // Room in the list: every new origin is written (memo.test is already there).
      for (let i = 0; i < INSTALLS_CAP - 1; i++) {
        await recordOrigin(w.t.db, pid, `https://s${String(i).padStart(2, "0")}.test`);
      }
      expect(await rowsOf()).toHaveLength(INSTALLS_CAP);
      // Full, and an origin was first seen within the last minute: a new one writes nothing.
      for (let i = 0; i < 5; i++) await recordOrigin(w.t.db, pid, `https://flood-${i}.test`);
      let origins = (await rowsOf()).map((r) => r.origin);
      expect(origins).toHaveLength(INSTALLS_CAP);
      expect(origins.some((o) => o.startsWith("https://flood-"))).toBe(false);
      expect(origins).toContain("https://memo.test");
      // A known origin still updates and pushes nothing out.
      await w.t.db
        .update(schema.widgetOriginSeen)
        .set({ lastSeenAt: new Date("2026-01-01T00:00:00Z") })
        .where(eq(schema.widgetOriginSeen.origin, "https://s05.test"));
      await recordOrigin(w.t.db, pid, "https://s05.test");
      const s05 = (await rowsOf()).find((r) => r.origin === "https://s05.test");
      expect(s05?.lastSeenAt.getTime()).toBeGreaterThan(Date.parse("2026-01-02T00:00:00Z"));
      expect(await rowsOf()).toHaveLength(INSTALLS_CAP);
      // A minute later one new origin may take the least recently seen row's place, once.
      await w.t.db
        .update(schema.widgetOriginSeen)
        .set({
          firstSeenAt: new Date(Date.now() - (EVICT_INTERVAL_S + 5) * 1000),
          lastSeenAt: sql`${schema.widgetOriginSeen.lastSeenAt} - interval '2 minutes'`,
        })
        .where(eq(schema.widgetOriginSeen.projectId, pid));
      await w.t.db
        .update(schema.widgetOriginSeen)
        .set({ lastSeenAt: new Date("2025-01-01T00:00:00Z") })
        .where(eq(schema.widgetOriginSeen.origin, "https://s00.test"));
      await recordOrigin(w.t.db, pid, "https://late-0.test");
      await recordOrigin(w.t.db, pid, "https://late-1.test");
      origins = (await rowsOf()).map((r) => r.origin);
      expect(origins).toHaveLength(INSTALLS_CAP);
      expect(origins).toContain("https://late-0.test");
      expect(origins).not.toContain("https://late-1.test");
      expect(origins).not.toContain("https://s00.test");
    });

    it("stores the origin normalised: differently-cased headers give one row", async () => {
      const pid = w.P1;
      const before = (await seen()).length;
      for (const o of ["HTTPS://Case.Test", "https://case.test", "hTtPs://CASE.test:443"]) {
        await recordOrigin(w.t.db, pid, o);
      }
      const rows = (await seen()).filter((r) => r.origin.toLowerCase() === "https://case.test");
      expect(rows.map((r) => r.origin)).toEqual(["https://case.test"]);
      expect(await seen()).toHaveLength(before + 1);
      // Over HTTP too: the allowed shop origin sent with odd casing is the existing row.
      const res = await widgetCall(w, pk, "HTTPS://SHOP.test", null, "GET", "/config");
      expect(res.status).toBe(200);
      await new Promise((r) => setTimeout(r, 150));
      expect((await seen()).filter((r) => r.origin.toLowerCase().includes("shop.test"))).toEqual([
        expect.objectContaining({ origin: "https://shop.test" }),
      ]);
      await w.t.db
        .delete(schema.widgetOriginSeen)
        .where(eq(schema.widgetOriginSeen.origin, "https://case.test"));
      // Not an origin at all: nothing is written.
      await recordOrigin(w.t.db, pid, "javascript:alert(1)");
      await recordOrigin(w.t.db, pid, "not a url");
      expect(await seen()).toHaveLength(before);
    });

    it("GET /projects/:id/installs: newest first; allowed flips when the domain is removed", async () => {
      await recordOrigin(w.t.db, w.P1, "https://old.test");
      const list = async () => {
        const res = await w.call(w.users.padmin, "GET", `/projects/${w.P1}/installs`);
        expect(res.status).toBe(200);
        return (await json<{ installs: WidgetInstall[] }>(res)).installs;
      };
      const before = await list();
      expect(before.map((i) => [i.origin, i.allowed])).toEqual([
        ["https://old.test", false],
        ["https://shop.test", true],
      ]);
      expect(Object.keys(before[0] ?? {}).sort()).toEqual(
        ["allowed", "firstSeenAt", "lastSeenAt", "origin"].sort(),
      );
      const patched = await w.call(w.users.padmin, "PATCH", `/projects/${w.P1}`, {
        allowedDomains: ["other.test"],
      });
      expect(patched.status).toBe(200);
      expect((await list()).every((i) => !i.allowed)).toBe(true);
      await w.call(w.users.padmin, "PATCH", `/projects/${w.P1}`, {
        allowedDomains: ["shop.test"],
      });
    });

    it("read permission: project admin passes; moderator, reporter, keys, strangers do not", async () => {
      const path = `/projects/${w.P1}/installs`;
      expect((await w.call(w.users.padmin, "GET", path)).status).toBe(200);
      expect((await w.call(w.users.mod, "GET", path)).status).toBe(403);
      expect((await w.call(w.users.rep, "GET", path)).status).toBe(403);
      expect((await w.call(null, "GET", path)).status).toBe(401);
      expect((await w.call(w.users.xowner, "GET", path)).status).toBe(404);
      expect((await w.call(w.keys.rw, "GET", path)).status).toBe(403);
      expect((await w.call(w.keys.x, "GET", path)).status).toBe(404);
      // A reporter of P2 does not see P1 at all.
      expect((await w.call(w.users.rep2, "GET", path)).status).toBe(404);
    });

    it("rows go with the project", async () => {
      const res = await w.call(w.users.owner, "DELETE", `/projects/${w.P2}`);
      expect(res.status).toBe(204);
      expect(
        await w.t.db
          .select()
          .from(schema.widgetOriginSeen)
          .where(eq(schema.widgetOriginSeen.projectId, w.P2)),
      ).toHaveLength(0);
    });
  });
});
