import { schema } from "@overmark/db";
import {
  ApiError,
  EMAIL_PREVIEW_IDS,
  type EmailPreviewId,
  type EmailPreviewList,
  emailPreviewQuery,
} from "@overmark/shared";
import { and, eq } from "drizzle-orm";
import { Hono } from "hono";
import { fromHeader, renderEmail } from "../../mail/render";
import { ACCOUNT_PREVIEWS, SAMPLES } from "../../mail/samples";
import { authorize } from "../../permissions/authorize";
import { loadOrganization, projectAccess } from "../../services/access";
import { type Branding, OVERMARK_BRANDING, resolveBranding } from "../../services/branding";
import { parseQuery, pathId, type V1Env, who } from "../middleware";
import type { V1Deps } from "./context";

// Email previews (notifications design §7): sample data only, rendered with the organization's
// or a project's resolved branding, for people with `org.branding`. The documents are shown in a
// `sandbox=""` iframe of the dashboard; their own CSP allows no script either.

export const PREVIEW_CSP =
  "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; frame-ancestors 'self'; sandbox";

/**
 * The logo as the preview document loads it: the path of our own `/api/v1/logos/<id>`, so the
 * image is same-origin under `img-src 'self'` even when `PUBLIC_URL` is not the origin the
 * dashboard is opened on (as the dashboard's own logo field, Deviations B1). Real emails keep the
 * absolute URL.
 */
export function previewLogoSrc(logoUrl: string | null, publicUrl: string): string | null {
  if (!logoUrl) return null;
  const prefix = `${publicUrl}/api/v1/logos/`;
  if (!logoUrl.startsWith(prefix)) return null;
  const id = logoUrl.slice(prefix.length);
  return /^[A-Za-z0-9_-]+$/.test(id) ? `/api/v1/logos/${id}` : null;
}

const ID = new RegExp(`^(${EMAIL_PREVIEW_IDS.join("|")})\\.(html|txt)$`);

export function emailPreviewRoutes(deps: V1Deps) {
  const { db, config } = deps;
  const app = new Hono<V1Env>();

  async function brandingFor(c: Parameters<typeof who>[0]) {
    const w = await who(c, deps);
    if (w.actor.type === "api_key") {
      throw new ApiError("forbidden", "API keys cannot preview emails.");
    }
    const orgId = pathId(c, "orgId");
    const o = await loadOrganization(db, w.actor, orgId).catch(async (error: unknown) => {
      // Someone with a project role in this organization knows it exists: 403, not 404.
      const [known] = await db
        .select({ id: schema.project.id })
        .from(schema.project)
        .where(and(eq(schema.project.organizationId, orgId), projectAccess(w.actor)))
        .limit(1);
      if (known) throw new ApiError("forbidden", "You do not have permission to do this.");
      throw error;
    });
    await authorize(deps, w, "org.branding", o.resource);
    const { projectId } = parseQuery(c, emailPreviewQuery);
    if (projectId) {
      const [row] = await db
        .select({ id: schema.project.id })
        .from(schema.project)
        .where(and(eq(schema.project.id, projectId), eq(schema.project.organizationId, o.id)));
      if (!row) throw new ApiError("not_found", "No such project.");
    }
    const resolved = await resolveBranding(
      db,
      { organizationId: o.id, projectId: projectId ?? null },
      { publicUrl: config.publicUrl },
    );
    return { ...resolved, logoUrl: previewLogoSrc(resolved.logoUrl, config.publicUrl) };
  }

  const brandingOf = (id: EmailPreviewId, branding: Branding) =>
    ACCOUNT_PREVIEWS.has(id) ? OVERMARK_BRANDING : branding;

  app.get("/organizations/:orgId/email-previews", async (c) => {
    const branding = await brandingFor(c);
    const templates: EmailPreviewList["templates"] = [];
    for (const id of EMAIL_PREVIEW_IDS) {
      if (!config.billing && id.startsWith("billing-")) continue;
      const sample = SAMPLES[id];
      const b = brandingOf(id, branding);
      const { subject } = await renderEmail(sample.message, b);
      templates.push({
        id,
        label: sample.label,
        subject,
        fromName: fromHeader(b.brandName, "").name,
      });
    }
    return c.json({ templates } satisfies EmailPreviewList);
  });

  app.get("/organizations/:orgId/email-previews/:file", async (c) => {
    if (!config.billing && c.req.param("file").startsWith("billing-"))
      throw new ApiError("not_found", "No such template.");
    const match = ID.exec(c.req.param("file"));
    if (!match) throw new ApiError("not_found", "No such email preview.");
    const id = match[1] as EmailPreviewId;
    const branding = await brandingFor(c);
    const rendered = await renderEmail(SAMPLES[id].message, brandingOf(id, branding));
    const headers = {
      "Content-Security-Policy": PREVIEW_CSP,
      "X-Frame-Options": "SAMEORIGIN",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
    };
    if (match[2] === "txt") {
      return c.body(rendered.text, 200, {
        ...headers,
        "Content-Type": "text/plain; charset=utf-8",
      });
    }
    return c.body(rendered.html, 200, { ...headers, "Content-Type": "text/html; charset=utf-8" });
  });

  return app;
}
