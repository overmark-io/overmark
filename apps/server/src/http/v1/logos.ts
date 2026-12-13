import { ApiError, LOGO_LIMITS } from "@overmark/shared";
import type { Context, MiddlewareHandler } from "hono";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { authorize } from "../../permissions/authorize";
import { loadOrganization, loadProject } from "../../services/access";
import * as branding from "../../services/branding";
import { StorageError, StorageOffError } from "../../storage/types";
import { clientIp } from "../client-ip";
import { pathId, type V1Env, type Who, write, writeBytes } from "../middleware";
import { authorizeVisible, type V1Deps } from "./context";
import { uploadSlot } from "./uploads";

// Logos (notifications design §6.2): upload and remove for the organization default and a
// project override (`org.branding`, project admins 403 as for branding), and the public,
// immutable `GET /api/v1/logos/:logoId` that mail clients load anonymously.

type C = Context<V1Env>;

const limitLogo = bodyLimit({
  maxSize: LOGO_LIMITS.maxBytes,
  onError: () => {
    throw new ApiError("payload_too_large", "Logos are limited to 256 KB.");
  },
});

/** `uploadIp`, one of the upload slots, then the 256 KiB body limit (as `uploadBody`). */
function logoBody(deps: Pick<V1Deps, "limiter" | "config">): MiddlewareHandler<V1Env> {
  return async (c, next) => {
    if (c.req.method !== "PUT") return next();
    const ip = clientIp(c, deps.config.trustedProxyHops) ?? "unknown";
    deps.limiter.hit("uploadIp", ip);
    const release = uploadSlot(ip, deps.config.rateLimitScale > 1 ? 8 : undefined);
    try {
      await limitLogo(c, next);
    } finally {
      release();
    }
  };
}

const LOGO_BODY = { types: LOGO_LIMITS.types, maxBytes: LOGO_LIMITS.maxBytes } as const;

function principalKey(w: Who): string {
  switch (w.actor.type) {
    case "user":
      return `user:${w.actor.userId}`;
    case "guest":
      return `guest:${w.actor.guestId}`;
    case "api_key":
      return `api_key:${w.actor.keyId}`;
    case "anonymous":
      throw new ApiError("unauthenticated", "Sign in or send an API key.");
  }
}

function etagMatches(header: string | undefined, etag: string): boolean {
  if (!header) return false;
  return header.split(",").some((tag) => {
    const t = tag.trim();
    return t === "*" || t.replace(/^W\//, "") === etag;
  });
}

export function logoRoutes(deps: V1Deps) {
  const { db, config } = deps;
  const app = new Hono<V1Env>();
  const publicUrl = config.publicUrl;

  /** The organization or project target with the `org.branding` decision. */
  async function target(c: C, w: Who, scope: "organization" | "project") {
    if (scope === "organization") {
      const o = await loadOrganization(db, w.actor, pathId(c, "id"));
      const { caller } = await authorize(deps, w, "org.branding", o.resource);
      return { caller, target: { organizationId: o.id } };
    }
    const p = await loadProject(db, w.actor, pathId(c, "id"));
    const { caller } = await authorizeVisible(deps, w, "org.branding", {
      type: "organization",
      organizationId: p.row.organizationId,
    });
    return { caller, target: { organizationId: p.row.organizationId, projectId: p.row.id } };
  }

  for (const scope of ["organization", "project"] as const) {
    const path = `/${scope === "organization" ? "organizations" : "projects"}/:id/branding/logo`;
    app.use(path, logoBody(deps));

    app.put(path, async (c) => {
      const { w, bytes, type } = await writeBytes(c, deps, LOGO_BODY);
      const t = await target(c, w, scope);
      deps.limiter.hit("logoWrite", principalKey(w));
      const logo = branding.prepareLogo(bytes, type);
      return c.json(
        await branding.putLogo({ db, storage: deps.storage, publicUrl }, t.caller, t.target, logo),
      );
    });

    app.delete(path, async (c) => {
      const { w } = await write(c, deps, null);
      const t = await target(c, w, scope);
      deps.limiter.hit("logoWrite", principalKey(w));
      return c.json(await branding.removeLogo(db, t.caller, t.target, publicUrl));
    });
  }

  app.get("/logos/:logoId", async (c) => {
    const logoId = pathId(c, "logoId");
    deps.limiter.hit("logoRead", clientIp(c, config.trustedProxyHops) ?? "unknown");
    const row = await branding.findLogo(db, logoId);
    if (!row) throw new ApiError("not_found", "No such logo.");
    const etag = `"${row.sha256}"`;
    const headers: Record<string, string> = {
      "Content-Type": row.contentType,
      "Cache-Control": "public, max-age=31536000, immutable",
      ETag: etag,
      "Content-Disposition": "inline",
      "Content-Security-Policy": "default-src 'none'; sandbox",
      "Cross-Origin-Resource-Policy": "cross-origin",
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
    };
    if (etagMatches(c.req.header("If-None-Match"), etag)) return c.body(null, 304, headers);
    let object: Awaited<ReturnType<typeof deps.storage.get>>;
    try {
      object = await deps.storage.get(row.storageKey);
    } catch (error) {
      if (error instanceof StorageError || error instanceof StorageOffError) {
        throw new ApiError("storage_unavailable", "File storage is not available right now.", {
          retryAfter: 30,
        });
      }
      throw error;
    }
    if (!object) {
      deps.logger.warn({ logoId }, "logo file missing from storage");
      throw new ApiError("not_found", "No such logo.");
    }
    return c.body(object.body, 200, { ...headers, "Content-Length": String(row.size) });
  });

  return app;
}
