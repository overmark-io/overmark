import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { newId, schema } from "@overmark/db";
import {
  apiErrorSchema,
  type CommentDetail,
  type Upload,
  type WidgetConfig,
} from "@overmark/shared";
import { and, eq, isNull } from "drizzle-orm";
import { pino } from "pino";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createPlans, type Plans } from "../../plans";
import * as widgetConnect from "../../services/widget-connect";
import { createLocalStorage } from "../../storage/local";
import { createOffStorage } from "../../storage/off";
import type { Storage } from "../../storage/types";
import { StorageError } from "../../storage/types";
import { TEST_RATE_LIMITS } from "../../test/harness";
import { userCaller } from "../../test/helpers";
import {
  actlChunk,
  concatBytes,
  exifSegment,
  JPEG_BASELINE,
  makePng,
  textChunk,
  WEBP_ANIMATED,
  WEBP_LOSSY,
  withJpegSegments,
} from "../../test/images";
import { tempLocalStorage } from "../../test/storage";
import {
  COMMENT_DOMAINS,
  createWorld,
  postComment,
  publicKeyOf,
  type SeededComments,
  seedComments,
  setAccess,
  setVisibility,
  uploadCall,
  uploadImage,
  type World,
  widgetCall,
} from "../../test/world";
import { databaseReachable } from "../../test-db";
import type { RateLimits } from "../rate-limit";

// Screenshots design §10.3 tests 1–10: upload by every actor, body and type checks, rate limits,
// the pending cap, the plan quota, storage states, claiming at comment create, serving with
// visibility on every request, headers, and removing a screenshot.

const reachable = await databaseReachable();
const SHOP = `https://${COMMENT_DOMAINS.P1}`;
const URL_P1 = (path = "/shot") => `${SHOP}${path}`;

async function json<T>(res: Response): Promise<T> {
  return (await res.json()) as T;
}
const code = async (res: Response) => apiErrorSchema.parse(await res.json()).error.code;
const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
const PNG = makePng(64, 40);
const SOI = new Uint8Array([0xff, 0xd8]);
/** A baseline frame header of a 32 × 32, three-component JPEG. */
const SOF0 = new Uint8Array([
  0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x20, 0x00, 0x20, 0x03, 0x01, 0x11, 0x00, 0x02, 0x11, 0x01,
  0x03, 0x11, 0x01,
]);

/** A widget token for `user` on `projectId` from `origin`, through approve + redeem. */
async function widgetToken(w: World, userId: string, projectId: string, origin = SHOP) {
  const [s] = await w.t.db
    .select({ id: schema.session.id })
    .from(schema.session)
    .where(eq(schema.session.userId, userId))
    .limit(1);
  if (!s) throw new Error("no session");
  const codeText = await widgetConnect.approve(w.t.db, userCaller(userId), {
    projectId,
    origin,
    authSessionId: s.id,
    ownOrigins: [],
  });
  return (await widgetConnect.redeem(w.t.db, { code: codeText, projectId, origin })).token;
}

/** Bytes of a raw upload to the widget route. */
function widgetUpload(
  w: World,
  pk: string,
  token: string | null,
  bytes: Uint8Array,
  origin: string | null = SHOP,
  type = "image/png",
) {
  const headers: Record<string, string> = { "content-type": type };
  if (origin) headers.origin = origin;
  if (token) headers.authorization = `Bearer ${token}`;
  return w.t.request(`/api/v1/w/${pk}/uploads`, {
    method: "POST",
    headers,
    body: bytes as unknown as NonNullable<RequestInit["body"]>,
  });
}

/** GET of a stored file's bytes from local storage. */
function fileOf(storage: Storage, key: string): Buffer {
  return readFileSync(join((storage as ReturnType<typeof createLocalStorage>).root, key));
}

async function rowOf(w: World, id: string) {
  const [row] = await w.t.db.select().from(schema.attachment).where(eq(schema.attachment.id, id));
  return row;
}

describe.skipIf(!reachable)("screenshot uploads and attachments", () => {
  let w: World;
  let s: SeededComments;
  let pk: { P1: string; P2: string };

  beforeAll(async () => {
    w = await createWorld();
    s = await seedComments(w);
    pk = { P1: await publicKeyOf(w, w.P1), P2: await publicKeyOf(w, w.P2) };
    await setVisibility(w, w.P1, "all");
  });
  afterAll(() => w?.t.close());
  // Each test starts below everyone's pending cap (5 unclaimed uploads per principal).
  beforeEach(async () => {
    await w.t.db.delete(schema.attachment).where(isNull(schema.attachment.commentId));
  });

  describe("test 1: who may upload", () => {
    it("a session cookie with the instance Origin, a guest, a user bearer and a read-write key", async () => {
      for (const cred of [w.users.rep, w.guests.p1.token, w.users.mod.bearer, w.keys.rw]) {
        const res = await uploadCall(w, cred, w.P1, PNG);
        expect(res.status).toBe(201);
        const { upload } = await json<{ upload: Upload }>(res);
        expect(upload).toMatchObject({ contentType: "image/png", width: 64, height: 40 });
        expect(Date.parse(upload.expiresAt) - Date.now()).toBeGreaterThan(59 * 60_000);
      }
    });

    it("a cookie without the instance Origin is 403 csrf", async () => {
      const res = await uploadCall(w, w.users.rep, w.P1, PNG, "image/png", {
        origin: "https://evil.test",
      });
      expect(res.status).toBe(403);
      expect(await code(res)).toBe("csrf");
    });

    it("a read-only key is 403 read_only; anonymous is 401; a stranger 404", async () => {
      const ro = await uploadCall(w, w.keys.ro, w.P1, PNG);
      expect(ro.status).toBe(403);
      expect(await code(ro)).toBe("read_only");
      expect((await uploadCall(w, null, w.P1, PNG)).status).toBe(401);
      expect((await uploadCall(w, w.users.stranger, w.P1, PNG)).status).toBe(404);
    });

    it("a widget token on its project and origin; another project's or origin's is 401", async () => {
      const token = await widgetToken(w, w.users.mod.userId, w.P1);
      expect((await widgetUpload(w, pk.P1, token, PNG)).status).toBe(201);
      expect(
        (await widgetUpload(w, pk.P2, token, PNG, `https://${COMMENT_DOMAINS.P2}`)).status,
      ).toBe(401);
      await w.t.db
        .update(schema.project)
        .set({ allowedDomains: [COMMENT_DOMAINS.P1, "other.test"] })
        .where(eq(schema.project.id, w.P1));
      try {
        expect((await widgetUpload(w, pk.P1, token, PNG, "https://other.test")).status).toBe(401);
      } finally {
        await w.t.db
          .update(schema.project)
          .set({ allowedDomains: [COMMENT_DOMAINS.P1] })
          .where(eq(schema.project.id, w.P1));
      }
      expect((await widgetUpload(w, pk.P1, null, PNG)).status).toBe(401);
      expect(
        (await widgetUpload(w, pk.P1, w.guests.p1.token, PNG, "https://evil.test")).status,
      ).toBe(403);
    });
  });

  describe("test 2: body, type and image checks", () => {
    it("a Content-Type outside the three is 415", async () => {
      for (const type of ["image/svg+xml", "image/gif", "application/octet-stream", "text/html"]) {
        const res = await uploadCall(w, w.users.rep, w.P1, PNG, type);
        expect(res.status, type).toBe(415);
        expect(await code(res)).toBe("unsupported_media_type");
      }
      // Parameters are ignored.
      expect(
        (await uploadCall(w, w.users.rep, w.P1, PNG, "image/png; charset=binary")).status,
      ).toBe(201);
    });

    it("a body over 2 MiB is 413, also chunked and with a lying Content-Length", async () => {
      const big = new Uint8Array(2_097_153);
      const res = await uploadCall(w, w.users.rep, w.P1, big);
      expect(res.status).toBe(413);
      expect(await code(res)).toBe("payload_too_large");
      const chunks = new ReadableStream({
        start(controller) {
          for (let i = 0; i < 33; i++) controller.enqueue(new Uint8Array(65_536));
          controller.close();
        },
      });
      const chunked = await w.t.request(`/api/v1/projects/${w.P1}/uploads`, {
        method: "POST",
        headers: { "content-type": "image/png", authorization: `Bearer ${w.guests.p1.token}` },
        body: chunks,
        duplex: "half",
      } as RequestInit);
      expect(chunked.status).toBe(413);
      const lying = await uploadCall(w, w.guests.p1.token, w.P1, PNG, "image/png", {
        "content-length": String(3_000_000),
      });
      expect(lying.status).toBe(413);
    });

    it("the global 64 kB limit does not apply to uploads, but still to everything else", async () => {
      const png = makePng(400, 300, {
        pixel: (x, y) => [(x * 7) % 256, (y * 13) % 256, (x ^ y) % 256],
      });
      expect(png.length).toBeGreaterThan(64 * 1024);
      expect((await uploadCall(w, w.users.rep, w.P1, png)).status).toBe(201);
      const res = await w.call(w.users.rep, "POST", `/projects/${w.P1}/comments`, {
        body: "x".repeat(70_000),
        url: URL_P1(),
      });
      expect(res.status).toBe(413);
    });

    it("a type that differs from the magic, and every refusal of imageInfo, is 400", async () => {
      for (const [bytes, type] of [
        [PNG, "image/webp"],
        [JPEG_BASELINE, "image/png"],
        [WEBP_ANIMATED, "image/webp"],
        [makePng(32, 32, { before: [actlChunk()] }), "image/png"],
        [makePng(15, 32), "image/png"],
        [makePng(32, 32, { header: { width: 5000, height: 10 } }), "image/png"],
        [new Uint8Array(Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>")), "image/png"],
        // A valid frame header, then bytes that are no segment; then a segment running past the
        // end (review R5: these were 500).
        [
          concatBytes(SOI, SOF0, new Uint8Array(Buffer.from("this is not a jpeg segment"))),
          "image/jpeg",
        ],
        [concatBytes(SOI, SOF0, new Uint8Array([0xff, 0xe1, 0xff, 0xff, 0x00])), "image/jpeg"],
      ] as const) {
        const res = await uploadCall(w, w.users.rep, w.P1, bytes, type);
        expect(res.status).toBe(400);
        const body = apiErrorSchema.parse(await res.json());
        expect(body.error.code).toBe("validation");
        expect(body.error.details?.issues).toEqual([
          {
            path: ["image"],
            message: "not a WebP, PNG or JPEG image of at most 4096 × 4096 pixels",
          },
        ]);
      }
    });

    it("stores the sanitised bytes, and sha256 matches them", async () => {
      const dirty = makePng(32, 32, { before: [textChunk("GPS", "SECRET")] });
      const res = await uploadCall(w, w.users.rep, w.P1, dirty);
      const { upload } = await json<{ upload: Upload }>(res);
      const row = await rowOf(w, upload.id);
      const stored = fileOf(w.t.storage, row?.storageKey ?? "");
      expect(stored.includes("SECRET")).toBe(false);
      expect(row?.sha256).toBe(sha(stored));
      expect(row?.size).toBe(stored.length);
      expect(upload.size).toBe(stored.length);
      const jpeg = withJpegSegments(JPEG_BASELINE, exifSegment("GPS-SECRET"));
      const j = await json<{ upload: Upload }>(
        await uploadCall(w, w.users.rep, w.P1, jpeg, "image/jpeg"),
      );
      const jrow = await rowOf(w, j.upload.id);
      expect(fileOf(w.t.storage, jrow?.storageKey ?? "").includes("GPS-SECRET")).toBe(false);
      expect(jrow?.storageKey).toMatch(new RegExp(`^screenshots/${w.O1}/${w.P1}/[^/]+\\.jpg$`));
    });
  });

  describe("test 4: rate limits and the pending cap", () => {
    const limited = (over: Partial<RateLimits>) =>
      w.t.rebuild({ rateLimits: { ...TEST_RATE_LIMITS, ...over } });

    it.each([
      ["uploadWrite", { uploadWrite: { max: 1, windowMs: 60_000 } }],
      ["uploadIp", { uploadIp: { max: 1, windowMs: 60_000 } }],
      ["uploadBytes", { uploadBytes: { max: 1, windowMs: 60_000 } }],
    ] as const)("%s → 429 with Retry-After", async (_, over) => {
      const t2 = limited(over);
      const call = () =>
        t2.request(`/api/v1/projects/${w.P1}/uploads`, {
          method: "POST",
          headers: {
            "content-type": "image/png",
            authorization: `Bearer ${w.users.padmin.bearer}`,
          },
          body: PNG as unknown as NonNullable<RequestInit["body"]>,
        });
      const statuses: number[] = [];
      let last: Response | undefined;
      for (let i = 0; i < 3; i++) {
        last = await call();
        statuses.push(last.status);
      }
      expect(statuses).toContain(429);
      expect(Number(last?.headers.get("retry-after"))).toBeGreaterThan(0);
      // Pending uploads of this test do not count against the next one.
      await w.t.db
        .delete(schema.attachment)
        .where(eq(schema.attachment.uploaderId, w.users.padmin.userId));
    });

    describe("in-flight slots (review R4, R12)", () => {
      const proxied = () => w.t.rebuild({ env: { TRUSTED_PROXY_HOPS: "1" } });
      /** An upload that sent its headers and one byte and then waits; `end()` finishes it. */
      function halfSent(t2: ReturnType<typeof proxied>, ip: string, token?: string) {
        let ctrl!: ReadableStreamDefaultController<Uint8Array>;
        const body = new ReadableStream<Uint8Array>({
          start(c) {
            ctrl = c;
            c.enqueue(new Uint8Array([0x89]));
          },
        });
        const headers: Record<string, string> = {
          "content-type": "image/png",
          "x-forwarded-for": ip,
        };
        if (token) headers.authorization = `Bearer ${token}`;
        const done = t2.request(`/api/v1/projects/${w.P1}/uploads`, {
          method: "POST",
          headers,
          body,
          duplex: "half",
        } as RequestInit);
        return {
          done,
          end: async () => {
            ctrl.close();
            await done;
          },
        };
      }
      const full = (t2: ReturnType<typeof proxied>, ip: string, token?: string) =>
        t2.request(`/api/v1/projects/${w.P1}/uploads`, {
          method: "POST",
          headers: {
            "content-type": "image/png",
            "x-forwarded-for": ip,
            ...(token ? { authorization: `Bearer ${token}` } : {}),
          },
          body: PNG as unknown as NonNullable<RequestInit["body"]>,
        });
      const settle = () => new Promise((r) => setTimeout(r, 50));

      it("eight uploads in flight → the ninth is 503 busy with Retry-After; freed slots work again", async () => {
        const t2 = proxied();
        const held = Array.from({ length: 8 }, (_, i) => halfSent(t2, `10.0.8.${i}`));
        try {
          await settle();
          const ninth = await full(t2, "10.0.9.1", w.users.rep.bearer);
          expect(ninth.status).toBe(503);
          expect(await code(ninth)).toBe("busy");
          expect(Number(ninth.headers.get("retry-after"))).toBeGreaterThan(0);
        } finally {
          for (const h of held) await h.end();
        }
        expect((await full(t2, "10.0.9.1", w.users.rep.bearer)).status).toBe(201);
      });

      it("one address holds at most two slots; others still upload", async () => {
        const t2 = proxied();
        const held = [halfSent(t2, "10.0.2.1"), halfSent(t2, "10.0.2.1")];
        try {
          await settle();
          const third = await full(t2, "10.0.2.1");
          expect(third.status).toBe(503);
          expect(await code(third)).toBe("busy");
          expect((await full(t2, "10.0.2.2", w.users.rep.bearer)).status).toBe(201);
        } finally {
          for (const h of held) await h.end();
        }
        // Released: the address may upload again (no credentials → 401, not busy).
        expect((await full(t2, "10.0.2.1")).status).toBe(401);
      });

      it("uploadIp is counted before a slot is taken, also without credentials", async () => {
        const t2 = w.t.rebuild({
          env: { TRUSTED_PROXY_HOPS: "1" },
          rateLimits: { ...TEST_RATE_LIMITS, uploadIp: { max: 1, windowMs: 60_000 } },
        });
        expect((await full(t2, "10.0.3.1")).status).toBe(401);
        const second = await full(t2, "10.0.3.1");
        expect(second.status).toBe(429);
        expect(await code(second)).toBe("rate_limited");
        expect((await full(t2, "10.0.3.2", w.users.rep.bearer)).status).toBe(201);
      });
    });

    it("API keys skip uploadWrite but count uploadBytes", async () => {
      const t2 = limited({ uploadWrite: { max: 1, windowMs: 60_000 } });
      const call = () =>
        t2.request(`/api/v1/projects/${w.P1}/uploads`, {
          method: "POST",
          headers: { "content-type": "image/png", authorization: `Bearer ${w.keys.rw}` },
          body: PNG as unknown as NonNullable<RequestInit["body"]>,
        });
      expect((await call()).status).toBe(201);
      expect((await call()).status).toBe(201);
      const t3 = limited({ uploadBytes: { max: 1, windowMs: 60_000 } });
      const up = () =>
        t3.request(`/api/v1/projects/${w.P1}/uploads`, {
          method: "POST",
          headers: { "content-type": "image/png", authorization: `Bearer ${w.keys.rw}` },
          body: PNG as unknown as NonNullable<RequestInit["body"]>,
        });
      expect(PNG.length).toBeLessThanOrEqual(1024);
      expect((await up()).status).toBe(201);
      expect((await up()).status).toBe(429);
      await w.t.db.delete(schema.attachment).where(eq(schema.attachment.uploaderId, w.keyIds.rw));
    });

    it("at most 5 pending uploads per principal → 429 with the wait for the oldest", async () => {
      const u = await w.t.user(`pending-${newId()}@x.test`, "Pending");
      await w.t.db
        .insert(schema.projectMember)
        .values({ projectId: w.P1, userId: u.userId, role: "reporter" });
      for (let i = 0; i < 5; i++)
        expect((await uploadCall(w, u.bearer, w.P1, PNG)).status).toBe(201);
      const res = await uploadCall(w, u.bearer, w.P1, PNG);
      expect(res.status).toBe(429);
      const retry = Number(res.headers.get("retry-after"));
      expect(retry).toBeGreaterThan(3000);
      expect(retry).toBeLessThanOrEqual(3600);
    });

    it("uploadBytesProject counts public guests only, and only successful uploads", async () => {
      await setAccess(w, w.P2, { whoCanComment: "anyone" });
      const t2 = limited({ uploadBytesProject: { max: 1, windowMs: 60_000 } });
      try {
        const session = await widgetCall(
          { t: t2 },
          pk.P2,
          `https://${COMMENT_DOMAINS.P2}`,
          null,
          "POST",
          "/session",
          { name: "Visitor" },
        );
        expect(session.status).toBe(201);
        const visitor = (await json<{ token: string }>(session)).token;
        const up = (bytes: Uint8Array, type = "image/png") =>
          t2.request(`/api/v1/w/${pk.P2}/uploads`, {
            method: "POST",
            headers: {
              "content-type": type,
              authorization: `Bearer ${visitor}`,
              origin: `https://${COMMENT_DOMAINS.P2}`,
            },
            body: bytes as unknown as NonNullable<RequestInit["body"]>,
          });
        // A refused upload uses nothing of the project's budget.
        expect((await up(PNG, "image/webp")).status).toBe(400);
        expect((await up(PNG)).status).toBe(201);
        const second = await up(PNG);
        expect(second.status).toBe(429);
        // The upload refused by the budget left no row.
        const rows = await w.t.db
          .select()
          .from(schema.attachment)
          .where(eq(schema.attachment.projectId, w.P2));
        expect(rows.filter((r) => r.uploaderType === "guest")).toHaveLength(1);
        // Invited people are not counted.
        const rep2 = await t2.request(`/api/v1/projects/${w.P2}/uploads`, {
          method: "POST",
          headers: { "content-type": "image/png", authorization: `Bearer ${w.users.rep2.bearer}` },
          body: PNG as unknown as NonNullable<RequestInit["body"]>,
        });
        expect(rep2.status).toBe(201);
      } finally {
        await setAccess(w, w.P2, { whoCanComment: "invited" });
      }
    });
  });

  describe("test 5: plan quota", () => {
    it("with storageBytes set, the upload that would exceed it → 402; unlimited plans run no sum", async () => {
      const base = createPlans({ billing: false });
      const room: number[] = [];
      const plans: Plans = {
        ...base,
        getLimits: async () => ({
          projects: null,
          members: null,
          apiKeys: null,
          commentsPerProject: null,
          storageBytes: 1000,
        }),
        assertRoom: async (_db, _org, key, used, adding) => {
          room.push(used);
          if (used + adding > 1000) {
            const { ApiError } = await import("@overmark/shared");
            throw new ApiError("plan_limit_reached", "limit", { limit: key, max: 1000, used });
          }
        },
      };
      const t2 = w.t.rebuild({ plans });
      const res = await t2.request(`/api/v1/projects/${w.P2}/uploads`, {
        method: "POST",
        headers: { "content-type": "image/png", authorization: `Bearer ${w.users.rep2.bearer}` },
        body: makePng(200, 200, {
          pixel: (x, y) => [x % 256, y % 256, (x * y) % 256],
        }) as unknown as NonNullable<RequestInit["body"]>,
      });
      expect(res.status).toBe(402);
      expect(await code(res)).toBe("plan_limit_reached");
      expect(room).toHaveLength(1);
      // Unlimited: assertRoom is never asked.
      const counting: Plans = {
        ...base,
        assertRoom: async () => {
          throw new Error("assertRoom must not run on an unlimited plan");
        },
      };
      const t3 = w.t.rebuild({ plans: counting });
      const ok = await t3.request(`/api/v1/projects/${w.P2}/uploads`, {
        method: "POST",
        headers: { "content-type": "image/png", authorization: `Bearer ${w.users.rep2.bearer}` },
        body: PNG as unknown as NonNullable<RequestInit["body"]>,
      });
      expect(ok.status).toBe(201);
    });
  });

  describe("test 6: storage states and the project switch", () => {
    it("storage off → 403 screenshots_off, and /config says screenshots: false", async () => {
      const t2 = w.t.rebuild({ storage: createOffStorage() });
      const res = await t2.request(`/api/v1/projects/${w.P1}/uploads`, {
        method: "POST",
        headers: { "content-type": "image/png", authorization: `Bearer ${w.users.rep.bearer}` },
        body: PNG as unknown as NonNullable<RequestInit["body"]>,
      });
      expect(res.status).toBe(403);
      expect(await code(res)).toBe("screenshots_off");
      const config = await json<WidgetConfig>(
        await widgetCall({ t: t2 }, pk.P1, SHOP, null, "GET", "/config"),
      );
      expect(config.settings.capture).toEqual({
        screenshots: false,
        console: true,
        maskInputs: true,
      });
    });

    it("storage error → 503 storage_unavailable, and /config says screenshots: false", async () => {
      const broken = createLocalStorage("/nonexistent/overmark-test-storage");
      await broken.check();
      expect(broken.state().state).toBe("error");
      const t2 = w.t.rebuild({ storage: broken });
      const res = await t2.request(`/api/v1/projects/${w.P1}/uploads`, {
        method: "POST",
        headers: { "content-type": "image/png", authorization: `Bearer ${w.users.rep.bearer}` },
        body: PNG as unknown as NonNullable<RequestInit["body"]>,
      });
      expect(res.status).toBe(503);
      expect(await code(res)).toBe("storage_unavailable");
      const config = await json<WidgetConfig>(
        await widgetCall({ t: t2 }, pk.P1, SHOP, null, "GET", "/config"),
      );
      expect(config.settings.capture.screenshots).toBe(false);
    });

    it("/config reports the project's capture settings while storage works", async () => {
      const config = await json<WidgetConfig>(
        await widgetCall(w, pk.P1, SHOP, null, "GET", "/config"),
      );
      expect(config.settings.capture).toEqual({
        screenshots: true,
        console: true,
        maskInputs: true,
      });
    });

    it("the project switch off → 403", async () => {
      const patch = await w.call(w.users.owner, "PATCH", `/projects/${w.P2}`, {
        settings: { capture: { screenshots: false, console: false } },
      });
      expect(patch.status).toBe(200);
      try {
        const res = await uploadCall(w, w.users.rep2, w.P2, PNG);
        expect(res.status).toBe(403);
        expect(await code(res)).toBe("screenshots_off");
        const config = await json<WidgetConfig>(
          await widgetCall(w, pk.P2, `https://${COMMENT_DOMAINS.P2}`, null, "GET", "/config"),
        );
        expect(config.settings.capture).toEqual({
          screenshots: false,
          console: false,
          maskInputs: true,
        });
      } finally {
        await w.call(w.users.owner, "PATCH", `/projects/${w.P2}`, {
          settings: { capture: { screenshots: true, console: true } },
        });
      }
    });

    it("a put failure → 503, no row left, the key tombstoned", async () => {
      const inner = tempLocalStorage();
      await inner.check();
      const failing: Storage = {
        ...inner,
        driver: "local",
        put: async () => {
          throw new StorageError("local put EIO");
        },
        get: inner.get,
        delete: inner.delete,
        check: inner.check,
        state: inner.state,
      };
      const t2 = w.t.rebuild({ storage: failing });
      const before = await w.t.db.select().from(schema.attachment);
      const tombsBefore = await w.t.db.select().from(schema.storageDeletion);
      const res = await t2.request(`/api/v1/projects/${w.P1}/uploads`, {
        method: "POST",
        headers: { "content-type": "image/png", authorization: `Bearer ${w.users.rep.bearer}` },
        body: PNG as unknown as NonNullable<RequestInit["body"]>,
      });
      expect(res.status).toBe(503);
      expect(await code(res)).toBe("storage_unavailable");
      const after = await w.t.db.select().from(schema.attachment);
      expect(after.length).toBe(before.length);
      const tomb = await w.t.db.select().from(schema.storageDeletion);
      const mine = tomb.filter(
        (r) =>
          r.storageKey.startsWith(`screenshots/${w.O1}/${w.P1}/`) &&
          !tombsBefore.some((b) => b.storageKey === r.storageKey),
      );
      expect(mine.length).toBeGreaterThan(0);
      // Due later, not now: a PUT that timed out on our side may still land after a first
      // delete (review R11).
      for (const r of mine) {
        expect(r.nextAttemptAt.getTime()).toBeGreaterThan(Date.now() + 60_000);
        expect(r.nextAttemptAt.getTime()).toBeLessThanOrEqual(Date.now() + 2 * 60_000 + 5_000);
      }
      await w.t.db.delete(schema.storageDeletion);
    });
  });

  describe("test 7: claiming an upload at comment create", () => {
    it("claims it: response and later GET carry the screenshot, highlight and point stored", async () => {
      const uploadId = await uploadImage(w, w.users.rep, w.P1, PNG);
      const res = await w.call(w.users.rep, "POST", `/projects/${w.P1}/comments`, {
        body: "with a picture",
        url: URL_P1(),
        screenshot: {
          uploadId,
          highlight: { x: 0.1, y: 0.2, w: 0.3, h: 0.4 },
          point: { x: 0.25, y: 0.5 },
        },
      });
      expect(res.status).toBe(201);
      const { comment } = await json<{ comment: CommentDetail }>(res);
      expect(comment.screenshot).toEqual({
        id: uploadId,
        url: `${w.t.config.publicUrl}/api/v1/attachments/${uploadId}`,
        contentType: "image/png",
        width: 64,
        height: 40,
        size: PNG.length,
        highlight: { x: 0.1, y: 0.2, w: 0.3, h: 0.4 },
        point: { x: 0.25, y: 0.5 },
        createdAt: expect.any(String),
      });
      const row = await rowOf(w, uploadId);
      expect(row).toMatchObject({ commentId: comment.id, expiresAt: null });
      expect(row?.attachedAt).toBeInstanceOf(Date);
      const got = await json<{ comment: CommentDetail }>(
        await w.call(w.users.mod, "GET", `/comments/${comment.id}`),
      );
      expect(got.comment.screenshot?.id).toBe(uploadId);
      const list = await json<{ items: CommentDetail[] }>(
        await w.call(w.users.mod, "GET", `/projects/${w.P1}/comments`),
      );
      expect(list.items.find((c) => c.id === comment.id)?.screenshot?.id).toBe(uploadId);
      expect(list.items.find((c) => c.id === s.rep)?.screenshot).toBeNull();
    });

    it("the same id again, someone else's, another project's, an expired and an unknown id → the same 400", async () => {
      const claimed = await uploadImage(w, w.users.rep, w.P1, PNG);
      await postComment(w, w.users.rep, w.P1, {
        body: "a",
        url: URL_P1(),
        screenshot: { uploadId: claimed },
      });
      const others = await uploadImage(w, w.users.mod, w.P1, PNG);
      const mineOnP2 = await uploadImage(w, w.users.owner, w.P2, PNG);
      const expired = await uploadImage(w, w.users.rep, w.P1, PNG);
      await w.t.db
        .update(schema.attachment)
        .set({
          createdAt: new Date(Date.now() - 2 * 3600_000),
          expiresAt: new Date(Date.now() - 1000),
        })
        .where(eq(schema.attachment.id, expired));
      const bodies: unknown[] = [];
      for (const [cred, uploadId] of [
        [w.users.rep, claimed],
        [w.users.rep, others],
        [w.users.owner, mineOnP2],
        [w.users.rep, expired],
        [w.users.rep, newId()],
      ] as const) {
        const res = await w.call(cred, "POST", `/projects/${w.P1}/comments`, {
          body: "b",
          url: URL_P1(),
          screenshot: { uploadId },
        });
        expect(res.status).toBe(400);
        bodies.push(await res.json());
      }
      for (const b of bodies) {
        expect(b).toEqual({
          error: {
            code: "validation",
            message: "Invalid request body.",
            details: {
              issues: [
                { path: ["screenshot", "uploadId"], message: "upload not found or expired" },
              ],
            },
          },
        });
      }
      expect((await rowOf(w, others))?.commentId).toBeNull();
    });

    it("a rolled-back create (mention refused) leaves the upload pending and reusable", async () => {
      const uploadId = await uploadImage(w, w.guests.p1.token, w.P1, PNG);
      const refused = await w.call(w.guests.p1.token, "POST", `/projects/${w.P1}/comments`, {
        body: `hi @[user:${w.users.xowner.userId}]`,
        url: URL_P1(),
        screenshot: { uploadId },
      });
      expect(refused.status).toBe(400);
      expect((await rowOf(w, uploadId))?.commentId).toBeNull();
      const id = await postComment(w, w.guests.p1.token, w.P1, {
        body: "again",
        url: URL_P1(),
        screenshot: { uploadId },
      });
      expect((await rowOf(w, uploadId))?.commentId).toBe(id);
    });

    it("refuses highlights and points outside the image", async () => {
      const uploadId = await uploadImage(w, w.users.rep, w.P1, PNG);
      for (const screenshot of [
        { uploadId, highlight: { x: 0.8, y: 0, w: 0.3, h: 0.1 } },
        { uploadId, highlight: { x: 0, y: 0, w: 0, h: 0.1 } },
        { uploadId, point: { x: 1.2, y: 0 } },
        { uploadId, extra: 1 },
      ]) {
        const res = await w.call(w.users.rep, "POST", `/projects/${w.P1}/comments`, {
          body: "b",
          url: URL_P1(),
          screenshot,
        });
        expect(res.status).toBe(400);
      }
    });

    it("screenshots switched off after the upload → 403 at create, upload stays pending", async () => {
      const uploadId = await uploadImage(w, w.users.rep2, w.P2, PNG);
      await w.call(w.users.owner, "PATCH", `/projects/${w.P2}`, {
        settings: { capture: { screenshots: false } },
      });
      try {
        const res = await w.call(w.users.rep2, "POST", `/projects/${w.P2}/comments`, {
          body: "b",
          url: `https://${COMMENT_DOMAINS.P2}/x`,
          screenshot: { uploadId },
        });
        expect(res.status).toBe(403);
        expect(await code(res)).toBe("screenshots_off");
      } finally {
        await w.call(w.users.owner, "PATCH", `/projects/${w.P2}`, {
          settings: { capture: { screenshots: true } },
        });
      }
    });

    it("the widget claims a widget upload in its create", async () => {
      const up = await widgetUpload(w, pk.P1, w.guests.p1.token, WEBP_LOSSY, SHOP, "image/webp");
      expect(up.status).toBe(201);
      const { upload } = await json<{ upload: Upload }>(up);
      const res = await widgetCall(w, pk.P1, SHOP, w.guests.p1.token, "POST", "/comments", {
        body: "from the widget",
        url: URL_P1("/w"),
        screenshot: { uploadId: upload.id, point: { x: 0.5, y: 0.5 } },
      });
      expect(res.status).toBe(201);
      const { comment } = await json<{ comment: CommentDetail }>(res);
      expect(comment.screenshot).toMatchObject({ id: upload.id, contentType: "image/webp" });
    });
  });

  describe("tests 8–9: serving", () => {
    let commentId: string;
    let attachmentId: string;
    let stored: Buffer;

    beforeAll(async () => {
      attachmentId = await uploadImage(w, w.users.rep, w.P1, PNG);
      commentId = await postComment(w, w.users.rep, w.P1, {
        body: "served",
        url: URL_P1("/served"),
        screenshot: { uploadId: attachmentId },
      });
      stored = fileOf(w.t.storage, (await rowOf(w, attachmentId))?.storageKey ?? "");
    });

    const get = (cred: Parameters<World["call"]>[0], id = attachmentId, extra = {}) =>
      w.call(cred, "GET", `/attachments/${id}`, undefined, extra);

    it("serves the bytes to everyone who may see the comment, keys included", async () => {
      for (const cred of [
        w.users.rep,
        w.users.mod,
        w.users.owner,
        w.users.root,
        w.keys.rw,
        w.keys.ro,
        w.guests.p1.token,
      ]) {
        const res = await get(cred);
        expect(res.status).toBe(200);
        expect(Buffer.from(await res.arrayBuffer()).equals(stored)).toBe(true);
      }
    });

    it("headers exactly as §5.2 on REST", async () => {
      const res = await get(w.users.mod);
      expect(Object.fromEntries(res.headers)).toMatchObject({
        "content-type": "image/png",
        "x-content-type-options": "nosniff",
        "content-disposition": `inline; filename="overmark-${commentId}.png"`,
        "cache-control": "private, no-cache",
        etag: `"${sha(stored)}"`,
        vary: "Authorization, Cookie",
        "content-security-policy": "default-src 'none'; sandbox",
        "cross-origin-resource-policy": "same-origin",
        "referrer-policy": "no-referrer",
        "content-length": String(stored.length),
      });
      expect(res.headers.get("access-control-allow-origin")).toBeNull();
    });

    it("hidden and missing look alike: reporter in own mode on another's comment, strangers, other orgs", async () => {
      const unknown = await (await get(w.users.mod, newId())).json();
      expect(unknown).toEqual({ error: { code: "not_found", message: "No such attachment." } });
      await setVisibility(w, w.P1, "own");
      try {
        const mine = await uploadImage(w, w.users.mod, w.P1, PNG);
        await postComment(w, w.users.mod, w.P1, {
          body: "mod's",
          url: URL_P1(),
          screenshot: { uploadId: mine },
        });
        for (const cred of [w.guests.p1.token, w.users.rep]) {
          const res = await get(cred, mine);
          expect(res.status).toBe(404);
          expect(await res.json()).toEqual(unknown);
        }
        // Mentioned → visible.
        const { insertMention } = await import("../../test/world");
        const [row] = await w.t.db
          .select()
          .from(schema.attachment)
          .where(eq(schema.attachment.id, mine));
        await insertMention(w, row?.commentId ?? "", { type: "guest", id: w.guests.p1.id });
        expect((await get(w.guests.p1.token, mine)).status).toBe(200);
      } finally {
        await setVisibility(w, w.P1, "all");
      }
      for (const cred of [w.users.stranger, w.users.rep2, w.keys.x, w.keys.p2, w.guests.p2.token]) {
        const res = await get(cred);
        expect(res.status).toBe(404);
        expect(await res.json()).toEqual(unknown);
      }
      expect((await get(null)).status).toBe(401);
    });

    it("pending uploads are never served", async () => {
      const pending = await uploadImage(w, w.users.rep, w.P1, PNG);
      expect((await get(w.users.rep, pending)).status).toBe(404);
    });

    it("If-None-Match → 304 without reading storage", async () => {
      let reads = 0;
      const spy: Storage = {
        ...w.t.storage,
        get: async (k) => {
          reads++;
          return w.t.storage.get(k);
        },
      };
      const t2 = w.t.rebuild({ storage: spy });
      const res = await t2.request(`/api/v1/attachments/${attachmentId}`, {
        headers: { authorization: `Bearer ${w.keys.rw}`, "if-none-match": `"${sha(stored)}"` },
      });
      expect(res.status).toBe(304);
      expect(res.headers.get("etag")).toBe(`"${sha(stored)}"`);
      expect(res.headers.get("cache-control")).toBe("private, no-cache");
      expect(reads).toBe(0);
      const again = await t2.request(`/api/v1/attachments/${attachmentId}`, {
        headers: { authorization: `Bearer ${w.keys.rw}`, "if-none-match": '"other"' },
      });
      expect(again.status).toBe(200);
      expect(reads).toBe(1);
    });

    it("a missing file → 404 and a warning; a storage failure → 503", async () => {
      const warnings: unknown[] = [];
      const logger = pino(
        { level: "warn" },
        { write: (line: string) => warnings.push(JSON.parse(line)) },
      );
      const empty = tempLocalStorage();
      await empty.check();
      const t2 = w.t.rebuild({ storage: empty, logger });
      const res = await t2.request(`/api/v1/attachments/${attachmentId}`, {
        headers: { authorization: `Bearer ${w.keys.rw}` },
      });
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({
        error: { code: "not_found", message: "The screenshot file is missing." },
      });
      expect(warnings).toContainEqual(
        expect.objectContaining({ attachmentId, msg: "screenshot file missing from storage" }),
      );
      const failing: Storage = {
        ...w.t.storage,
        get: async () => {
          throw new StorageError("s3 GET 500 InternalError");
        },
      };
      const t3 = w.t.rebuild({ storage: failing });
      const down = await t3.request(`/api/v1/attachments/${attachmentId}`, {
        headers: { authorization: `Bearer ${w.keys.rw}` },
      });
      expect(down.status).toBe(503);
      expect(await code(down)).toBe("storage_unavailable");
    });

    it("a row tampered to image/svg+xml is never served with that type", async () => {
      const id = await uploadImage(w, w.users.rep, w.P1, PNG);
      const cid = await postComment(w, w.users.rep, w.P1, {
        body: "t",
        url: URL_P1(),
        screenshot: { uploadId: id },
      });
      // The check constraint refuses it outright.
      await expect(
        w.t.db
          .update(schema.attachment)
          .set({ contentType: "image/svg+xml" })
          .where(eq(schema.attachment.id, id)),
      ).rejects.toMatchObject({ cause: expect.objectContaining({ code: "23514" }) });
      // Without the constraint, the server still refuses to serve it.
      await w.t.db.$client`alter table attachment drop constraint attachment_content_type`;
      try {
        await w.t.db
          .update(schema.attachment)
          .set({ contentType: "image/svg+xml" })
          .where(eq(schema.attachment.id, id));
        const res = await get(w.users.mod, id);
        expect(res.status).toBe(500);
        expect(res.headers.get("content-type")).not.toMatch(/svg/);
      } finally {
        await w.t.db
          .update(schema.attachment)
          .set({ contentType: "image/png" })
          .where(eq(schema.attachment.id, id));
        await w.t.db
          .$client`alter table attachment add constraint attachment_content_type check (content_type in ('image/webp', 'image/png', 'image/jpeg'))`;
      }
      void cid;
    });

    it("the widget route: CORS for the allowed origin, scoped to the key's project", async () => {
      const res = await widgetCall(
        w,
        pk.P1,
        SHOP,
        w.guests.p1.token,
        "GET",
        `/attachments/${attachmentId}`,
      );
      expect(res.status).toBe(200);
      expect(res.headers.get("access-control-allow-origin")).toBe(SHOP);
      expect(res.headers.get("vary")).toBe("Authorization, Cookie, Origin");
      expect(res.headers.get("cross-origin-resource-policy")).toBeNull();
      expect(res.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");
      expect(Buffer.from(await res.arrayBuffer()).equals(stored)).toBe(true);
      // Another project's key (the user can see P1, but the key is P2's) → 404.
      const other = await widgetCall(
        w,
        pk.P2,
        `https://${COMMENT_DOMAINS.P2}`,
        w.users.owner.bearer,
        "GET",
        `/attachments/${attachmentId}`,
      );
      expect(other.status).toBe(404);
      // A cookie alone does nothing here.
      const cookie = await widgetCall(
        w,
        pk.P1,
        SHOP,
        null,
        "GET",
        `/attachments/${attachmentId}`,
        undefined,
        {
          cookie: w.users.mod.cookie,
        },
      );
      expect(cookie.status).toBe(401);
    });

    it("attachmentRead limits reads on both routes (review R12)", async () => {
      const t2 = w.t.rebuild({
        rateLimits: { ...TEST_RATE_LIMITS, attachmentRead: { max: 1, windowMs: 60_000 } },
      });
      const rest = () =>
        t2.request(`/api/v1/attachments/${attachmentId}`, {
          headers: { authorization: `Bearer ${w.users.mod.bearer}` },
        });
      expect((await rest()).status).toBe(200);
      const limited = await rest();
      expect(limited.status).toBe(429);
      expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);
      const widget = () =>
        t2.request(`/api/v1/w/${pk.P1}/attachments/${attachmentId}`, {
          headers: { authorization: `Bearer ${w.guests.p1.token}`, origin: SHOP },
        });
      expect((await widget()).status).toBe(200);
      expect((await widget()).status).toBe(429);
    });

    it("an instance admin reading only the image leaves an instance.access row (review R19)", async () => {
      const root = w.users.root;
      const rows = () =>
        w.t.db
          .select()
          .from(schema.auditLog)
          .where(
            and(
              eq(schema.auditLog.action, "instance.access"),
              eq(schema.auditLog.actorId, root.userId),
              eq(schema.auditLog.organizationId, w.O1),
            ),
          );
      await w.t.db
        .delete(schema.auditLog)
        .where(
          and(
            eq(schema.auditLog.action, "instance.access"),
            eq(schema.auditLog.actorId, root.userId),
          ),
        );
      // A fresh app: its access log has not seen root yet.
      const t2 = w.t.rebuild();
      const res = await t2.request(`/api/v1/attachments/${attachmentId}`, {
        headers: { authorization: `Bearer ${root.bearer}` },
      });
      expect(res.status).toBe(200);
      const [row] = await rows();
      expect(row?.via).toBe("instance");
      // Members leave none.
      const before = (await w.t.db.select().from(schema.auditLog)).length;
      expect(
        (
          await t2.request(`/api/v1/attachments/${attachmentId}`, {
            headers: { authorization: `Bearer ${w.users.mod.bearer}` },
          })
        ).status,
      ).toBe(200);
      expect((await w.t.db.select().from(schema.auditLog)).length).toBe(before);
    });

    it("after removal → 404 at once", async () => {
      const id = await uploadImage(w, w.users.rep, w.P1, PNG);
      const cid = await postComment(w, w.users.rep, w.P1, {
        body: "r",
        url: URL_P1(),
        screenshot: { uploadId: id },
      });
      expect((await get(w.users.mod, id)).status).toBe(200);
      expect((await w.call(w.users.rep, "DELETE", `/comments/${cid}/screenshot`)).status).toBe(204);
      expect((await get(w.users.mod, id)).status).toBe(404);
    });
  });

  describe("test 10: removing a screenshot", () => {
    const withShot = async (author: Parameters<World["call"]>[0]) => {
      const uploadId = await uploadImage(w, author, w.P1, PNG);
      const id = await postComment(w, author, w.P1, {
        body: "s",
        url: URL_P1(),
        screenshot: { uploadId },
      });
      return { id, uploadId };
    };

    it("the author removes it without an audit row; the comment stays", async () => {
      const { id, uploadId } = await withShot(w.users.rep);
      const before = await w.t.db.select().from(schema.auditLog);
      expect((await w.call(w.users.rep, "DELETE", `/comments/${id}/screenshot`)).status).toBe(204);
      expect(await rowOf(w, uploadId)).toBeUndefined();
      const after = await w.t.db.select().from(schema.auditLog);
      expect(after.length).toBe(before.length);
      const got = await json<{ comment: CommentDetail }>(
        await w.call(w.users.rep, "GET", `/comments/${id}`),
      );
      expect(got.comment.screenshot).toBeNull();
      const again = await w.call(w.users.rep, "DELETE", `/comments/${id}/screenshot`);
      expect(again.status).toBe(404);
      expect(await res2msg(again)).toBe("This comment has no screenshot.");
    });

    it("a moderator removes someone else's, audited, with a comment.updated event", async () => {
      const events: string[] = [];
      w.t.events.on(async (_tx, e) => {
        events.push(e.type);
      });
      const { id } = await withShot(w.guests.p1.token);
      events.length = 0;
      expect((await w.call(w.users.mod, "DELETE", `/comments/${id}/screenshot`)).status).toBe(204);
      const [audit] = await w.t.db
        .select()
        .from(schema.auditLog)
        .where(eq(schema.auditLog.action, "comment.screenshot_delete"));
      expect(audit).toMatchObject({
        targetId: id,
        actorId: w.users.mod.userId,
        meta: { commentId: id, authorType: "guest", authorId: w.guests.p1.id },
      });
      expect(events).toContain("comment.updated");
    });

    it("another reporter is 403; a hidden thread is 404; the widget twin works", async () => {
      const { id } = await withShot(w.users.mod);
      expect((await w.call(w.users.rep, "DELETE", `/comments/${id}/screenshot`)).status).toBe(403);
      expect((await w.call(w.users.rep2, "DELETE", `/comments/${id}/screenshot`)).status).toBe(404);
      expect((await w.call(w.keys.ro, "DELETE", `/comments/${id}/screenshot`)).status).toBe(403);
      const mine = await withShot(w.guests.p1.token);
      const res = await widgetCall(
        w,
        pk.P1,
        SHOP,
        w.guests.p1.token,
        "DELETE",
        `/comments/${mine.id}/screenshot`,
      );
      expect(res.status).toBe(204);
    });
  });
});

async function res2msg(res: Response) {
  return apiErrorSchema.parse(await res.json()).error.message;
}
