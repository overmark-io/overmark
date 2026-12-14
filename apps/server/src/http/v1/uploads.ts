import { ApiError, can, SCREENSHOT_LIMITS, type ScreenshotType } from "@overmark/shared";
import type { Context, MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import { callerFor } from "../../permissions/authorize";
import { refusal } from "../../permissions/recheck";
import {
  assertStorageWorks,
  createUpload,
  findAttachment,
  prepareImage,
  storageUnavailable,
} from "../../services/attachments";
import * as comments from "../../services/comments/comments";
import { extensionOf } from "../../storage/keys";
import { StorageError, StorageOffError } from "../../storage/types";
import { clientIp } from "../client-ip";
import type { V1Env, Who } from "../middleware";
import type { CommentCtx, ProjectCtx } from "./comment-handlers";
import * as h from "./comment-handlers";
import type { V1Deps } from "./context";

// Upload, serve and remove of screenshots (screenshots design §3.2–3.7, §5), written once.
// `comments.ts` (REST) and `widget.ts` only map paths, read the body first (`writeBytes`) and
// build `ctx`; with a non-null `ctx.project` (the widget's) another project's thread is 404.

type C = Context<V1Env>;

/** Uploads in flight in this process (memory: ≤ 8 × 2 MiB of buffered bodies). */
export const MAX_IN_FLIGHT = 8;
/** Uploads in flight from one address (review R4): one client cannot hold every slot. */
export const MAX_IN_FLIGHT_PER_IP = 2;
let inFlight = 0;
const perIp = new Map<string, number>();

const busy = () =>
  new ApiError("busy", "Too many uploads at once. Try again in a moment.", { retryAfter: 2 });

/**
 * Takes one of the process-wide upload slots (and one of `ip`'s two) before the body is read,
 * or 503 `busy`. The returned release must run once the upload is done.
 */
export function uploadSlot(ip: string, perIpMax: number = MAX_IN_FLIGHT_PER_IP): () => void {
  const mine = perIp.get(ip) ?? 0;
  if (inFlight >= MAX_IN_FLIGHT || mine >= perIpMax) throw busy();
  inFlight++;
  perIp.set(ip, mine + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    inFlight--;
    const left = (perIp.get(ip) ?? 1) - 1;
    if (left > 0) perIp.set(ip, left);
    else perIp.delete(ip);
  };
}

/**
 * Route middleware of both upload routes (§3.3 steps 1–2): the per-address limit `uploadIp`,
 * then one of the 8 process-wide slots (at most 2 per address), then the 2 MiB body limit (a
 * `Content-Length` over it fails before reading; a chunked body is cut off as soon as it passes
 * it). The address limit comes first so that half-sent requests without credentials cannot hold
 * every slot (review R4). The global 64 kB limit skips these two paths (`app.ts`).
 */
export function uploadBody(deps: Pick<V1Deps, "limiter" | "config">): MiddlewareHandler<V1Env> {
  return async (c, next) => {
    const ip = clientIp(c, deps.config.trustedProxyHops) ?? "unknown";
    deps.limiter.hit("uploadIp", ip);
    // The demo and e2e run every browser from one address with `OVERMARK_RATE_LIMIT_SCALE`
    // (refused in production); there the per-address cap is the process-wide one.
    const release = uploadSlot(
      ip,
      deps.config.rateLimitScale > 1 ? MAX_IN_FLIGHT : MAX_IN_FLIGHT_PER_IP,
    );
    try {
      await limitUpload(c, next);
    } finally {
      release();
    }
  };
}

const limitUpload = bodyLimit({
  maxSize: SCREENSHOT_LIMITS.maxBytes,
  onError: () => {
    throw new ApiError("payload_too_large", "Uploads are limited to 2 MiB.");
  },
});

/**
 * The paths that take raw images under their own limit, which the global JSON body limit leaves
 * alone: the two screenshot uploads (`uploadBody`) and the two logo uploads (`logos.ts`,
 * notifications design §6.2).
 */
export const UPLOAD_PATH =
  /^\/api\/v1\/(?:(?:projects\/[A-Za-z0-9_-]{1,64}|w\/pk_[A-Za-z0-9_-]{16,64})\/uploads|(?:organizations|projects)\/[A-Za-z0-9_-]{1,64}\/branding\/logo)$/;

/** The raw upload body options of `writeBytes`. */
export const UPLOAD_BODY = {
  types: SCREENSHOT_LIMITS.types,
  maxBytes: SCREENSHOT_LIMITS.maxBytes,
} as const;

function principalKey(w: Who): string | null {
  switch (w.actor.type) {
    case "user":
      return `user:${w.actor.userId}`;
    case "guest":
      return `guest:${w.actor.guestId}`;
    case "api_key":
      return `api_key:${w.actor.keyId}`;
    case "anonymous":
      return null;
  }
}

/** §3.3 steps 4–10, after `writeBytes` read the body and resolved the actor. */
export async function upload(
  c: C,
  deps: V1Deps,
  ctx: ProjectCtx,
  raw: Uint8Array,
  type: ScreenshotType,
) {
  const key = principalKey(ctx.w);
  if (key === null) throw new ApiError("unauthenticated", "Sign in or send an API key.");
  const decision = can(ctx.w.actor, "comment.create", ctx.project.resource);
  if (!decision.allowed) throw refusal(decision.reason);
  const kib = Math.max(1, Math.ceil(raw.length / 1024));
  // `uploadIp` was counted by `uploadBody`, before the slot.
  if (ctx.w.actor.type !== "api_key") deps.limiter.hit("uploadWrite", key);
  deps.limiter.hit("uploadBytes", key, kib);
  const image = prepareImage(raw, type);
  assertStorageWorks(deps.storage);
  const isPublic = ctx.w.actor.type === "guest" && ctx.w.actor.selfRegistered;
  const projectId = ctx.project.row.id;
  const created = await createUpload(
    deps,
    callerFor(ctx.w, decision, deps.config.billing),
    { organizationId: ctx.project.row.organizationId, projectId },
    image,
    isPublic
      ? () =>
          deps.limiter.hit("uploadBytesProject", projectId, Math.ceil(image.bytes.length / 1024))
      : undefined,
  );
  return c.json({ upload: created }, 201);
}

/** `DELETE …/comments/:commentId/screenshot`: author or moderator (§3.7). */
export async function removeScreenshot(c: C, deps: V1Deps, ctx: CommentCtx, commentId: string) {
  const t = await h.threadForManage(deps, ctx, commentId);
  await comments.removeScreenshot(deps, t.caller, {
    projectId: t.thread.project.row.id,
    commentId: t.thread.comment.id,
  });
  return c.body(null, 204);
}

function etagMatches(header: string | undefined, etag: string): boolean {
  if (!header) return false;
  return header.split(",").some((tag) => {
    const t = tag.trim();
    return t === "*" || t.replace(/^W\//, "") === etag;
  });
}

/** §5.1: visibility on every request, 304 without storage, else the bytes streamed. */
export async function serve(
  c: C,
  deps: V1Deps,
  ctx: CommentCtx,
  attachmentId: string,
  route: "rest" | "widget",
) {
  const key = principalKey(ctx.w);
  if (key === null) throw new ApiError("unauthenticated", "Sign in or send an API key.");
  deps.limiter.hit("attachmentRead", key);
  const { row, thread, decision } = await findAttachment(
    deps.db,
    ctx.w.actor,
    attachmentId,
    ctx.project?.row.id,
  );
  // An instance admin reading another organization's image leaves the same trace as reading
  // its comment (review R19).
  if (decision.via === "instance" && ctx.w.actor.type === "user") {
    await deps.instanceAccess.note(
      deps.db,
      callerFor(ctx.w, decision, deps.config.billing),
      thread.project.row.organizationId,
      "comment.read",
    );
  }
  const type = row.contentType as ScreenshotType;
  if (!(SCREENSHOT_LIMITS.types as readonly string[]).includes(type)) {
    deps.logger.error({ attachmentId: row.id }, "attachment with an unexpected type");
    throw new Error("attachment with an unexpected type");
  }
  const etag = `"${row.sha256}"`;
  const headers: Record<string, string> = {
    "Content-Type": type,
    "X-Content-Type-Options": "nosniff",
    "Content-Disposition": `inline; filename="overmark-${row.commentId}.${extensionOf(type)}"`,
    "Cache-Control": "private, no-cache",
    ETag: etag,
    Vary: "Authorization, Cookie",
    "Content-Security-Policy": "default-src 'none'; sandbox",
    "Referrer-Policy": "no-referrer",
    ...(route === "rest" ? { "Cross-Origin-Resource-Policy": "same-origin" } : {}),
  };
  if (etagMatches(c.req.header("If-None-Match"), etag)) return c.body(null, 304, headers);
  let object: Awaited<ReturnType<typeof deps.storage.get>>;
  try {
    object = await deps.storage.get(row.storageKey);
  } catch (error) {
    if (error instanceof StorageError || error instanceof StorageOffError) {
      throw storageUnavailable();
    }
    throw error;
  }
  if (!object) {
    deps.logger.warn({ attachmentId: row.id }, "screenshot file missing from storage");
    throw new ApiError("not_found", "The screenshot file is missing.");
  }
  return c.body(object.body, 200, { ...headers, "Content-Length": String(row.size) });
}
