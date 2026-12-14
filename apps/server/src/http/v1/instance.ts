import { schema } from "@overmark/db";
import {
  ApiError,
  auditQuery,
  instanceUserLookupBody,
  transferBody,
  updateInstanceSettingsBody,
} from "@overmark/shared";
import { eq, sql } from "drizzle-orm";
import { Hono } from "hono";
import { adjust, adjustment, listPlans } from "../../billing/admin";
import { CAPTURE_FROM } from "../../mail/mailer";
import { authorize } from "../../permissions/authorize";
import { storageUsage } from "../../services/attachments";
import * as audit from "../../services/audit";
import * as instance from "../../services/instance";
import * as organizations from "../../services/organizations";
import { parseQuery, pathId, type V1Env, who, write } from "../middleware";
import type { V1Deps } from "./context";

/** A transfer needs a cookie session signed in within this window (design §4.2). */
export const FRESH_SESSION_MS = 15 * 60 * 1000;

export function instanceRoutes(deps: V1Deps) {
  const { db, config } = deps;
  const app = new Hono<V1Env>();

  const instanceResource = async () => ({
    type: "instance" as const,
    orgCreation: (await instance.getSettings(db, config)).orgCreation,
  });

  app.get("/instance", async (c) => {
    const [settings, adminId] = await Promise.all([
      instance.getSettings(db, config),
      instance.getAdminId(db),
    ]);
    return c.json({
      version: config.version,
      ...(config.legal ? { legal: config.legal } : {}),
      cloud: config.cloud,
      ...(config.cloud ? { billing: !!config.billing } : {}),
      emailEnabled: deps.mailer.enabled,
      signup: settings.signup,
      setupRequired: adminId === null,
    });
  });

  app.get("/instance/settings", async (c) => {
    const w = await who(c, deps);
    await authorize(deps, w, "instance.settings.read", await instanceResource());
    const [settings, adminId] = await Promise.all([
      instance.getSettings(db, config),
      instance.getAdminId(db),
    ]);
    const [admin] = adminId
      ? await db
          .select({ id: schema.user.id, name: schema.user.name, email: schema.user.email })
          .from(schema.user)
          .where(eq(schema.user.id, adminId))
      : [];
    return c.json({
      settings,
      admin: admin ?? null,
      status: {
        email: {
          enabled: deps.mailer.enabled,
          host: config.smtp?.host ?? null,
          from: config.smtp?.from ?? (config.mailCaptureDir ? CAPTURE_FROM : null),
        },
        storage: { ...deps.storage.state(), usage: await storageUsage(db) },
      },
    });
  });

  app.patch("/instance/settings", async (c) => {
    const { w, body } = await write(c, deps, updateInstanceSettingsBody);
    const { caller } = await authorize(
      deps,
      w,
      "instance.settings.update",
      await instanceResource(),
    );
    return c.json({ settings: await instance.updateSettings(db, caller, config, body) });
  });

  app.post("/instance/transfer", async (c) => {
    const { w, body } = await write(c, deps, transferBody);
    const { caller } = await authorize(deps, w, "instance.transfer", await instanceResource());
    const { sessionCreatedAt, authMethod } = w.resolved;
    if (
      authMethod !== "cookie" ||
      !sessionCreatedAt ||
      Date.now() - sessionCreatedAt.getTime() > FRESH_SESSION_MS
    ) {
      throw new ApiError(
        "fresh_session_required",
        "Sign in again in the dashboard (within the last 15 minutes) to transfer the instance.",
      );
    }
    return c.json(
      await instance.transferAdmin(db, caller, body.userId, {
        emailEnabled: deps.mailer.enabled,
      }),
    );
  });

  // Dashboard design SA6: find the account to transfer the instance to, by its exact address.
  // A read about the instance by its admin: not audited, rate-limited per actor.
  app.post("/instance/users/lookup", async (c) => {
    const { w, body } = await write(c, deps, instanceUserLookupBody);
    const { caller } = await authorize(deps, w, "instance.settings.read", await instanceResource());
    deps.limiter.hit("instanceLookup", `${caller.type}:${caller.id}`);
    const [found] = await db
      .select({
        id: schema.user.id,
        name: schema.user.name,
        email: schema.user.email,
        emailVerified: schema.user.emailVerified,
      })
      .from(schema.user)
      .where(eq(sql`lower(${schema.user.email})`, body.email));
    if (!found) throw new ApiError("not_found", "No account with that email address.");
    return c.json({ user: found });
  });

  app.get("/instance/organizations", async (c) => {
    const w = await who(c, deps);
    await authorize(deps, w, "instance.org.list", await instanceResource());
    return c.json({
      organizations: config.billing ? await listPlans(db) : await organizations.listAll(db),
    });
  });

  if (config.billing)
    app.patch("/instance/organizations/:orgId/billing", async (c) => {
      const { w, body } = await write(c, deps, adjustment);
      const resource = await instanceResource();
      const { caller } = await authorize(deps, w, "instance.settings.update", resource);
      const { sessionCreatedAt, authMethod } = w.resolved;
      if (
        authMethod !== "cookie" ||
        !sessionCreatedAt ||
        Date.now() - sessionCreatedAt.getTime() > FRESH_SESSION_MS
      )
        throw new ApiError("fresh_session_required", "Sign in again before changing billing.");
      await adjust(db, caller, resource, pathId(c, "orgId"), body);
      return c.body(null, 204);
    });

  app.get("/instance/audit", async (c) => {
    const w = await who(c, deps);
    await authorize(deps, w, "instance.audit.read", await instanceResource());
    const q = parseQuery(c, auditQuery);
    return c.json(await audit.list(db, { instance: true }, q));
  });

  return app;
}
