import {
  createWebhookBody,
  rotateWebhookSecretBody,
  updateWebhookBody,
  WEBHOOK_LIMITS,
  webhookDeliveriesQuery,
} from "@overmark/shared";
import { Hono } from "hono";
import { authorize } from "../../permissions/authorize";
import { loadProject } from "../../services/access";
import type { Caller } from "../../services/audit";
import * as webhooks from "../../services/webhooks";
import { parseQuery, pathId, type V1Env, type Who, who, write } from "../middleware";
import type { V1Deps } from "./context";

// Webhook endpoints of a project (MCP and webhooks design §3.6). Every route loads the project
// through the actor's access (404 outside it) and then needs `project.webhooks`: organization
// owners and admins, project admins and the instance admin (noted). Moderators, reporters, guests
// and API keys get 403.

export function webhookRoutes(deps: V1Deps) {
  const { db } = deps;
  const app = new Hono<V1Env>();
  const service = { db, config: deps.config, resolve: deps.webhooks.resolve };

  const access = async (w: Who, projectId: string) => {
    const p = await loadProject(db, w.actor, projectId);
    const { caller, decision } = await authorize(deps, w, "project.webhooks", p.resource);
    return {
      caller,
      target: { organizationId: p.row.organizationId, projectId: p.row.id },
      instanceAdmin: decision.via === "instance",
    };
  };
  const manage = (caller: Caller) =>
    deps.limiter.hit("webhookManage", `${caller.type}:${caller.id}`);
  const sending = (caller: Caller) =>
    deps.limiter.hit("webhookSend", `${caller.type}:${caller.id}`);

  const base = "/projects/:projectId/webhooks";

  app.get(base, async (c) => {
    const a = await access(await who(c, deps), pathId(c, "projectId"));
    return c.json({ webhooks: await webhooks.list(db, a.target) });
  });

  app.post(base, async (c) => {
    const { w, body } = await write(c, deps, createWebhookBody);
    const a = await access(w, pathId(c, "projectId"));
    manage(a.caller);
    const result = await webhooks.create(service, a.caller, a.target, body, {
      instanceAdmin: a.instanceAdmin,
    });
    c.header("Cache-Control", "no-store");
    return c.json(result, 201);
  });

  app.get(`${base}/:webhookId`, async (c) => {
    const a = await access(await who(c, deps), pathId(c, "projectId"));
    return c.json({ webhook: await webhooks.get(db, a.target, pathId(c, "webhookId")) });
  });

  app.patch(`${base}/:webhookId`, async (c) => {
    const { w, body } = await write(c, deps, updateWebhookBody);
    const a = await access(w, pathId(c, "projectId"));
    manage(a.caller);
    const webhook = await webhooks.update(
      service,
      a.caller,
      a.target,
      pathId(c, "webhookId"),
      body,
      { instanceAdmin: a.instanceAdmin },
    );
    return c.json({ webhook });
  });

  app.delete(`${base}/:webhookId`, async (c) => {
    const { w } = await write(c, deps, null);
    const a = await access(w, pathId(c, "projectId"));
    manage(a.caller);
    await webhooks.remove(service, a.caller, a.target, pathId(c, "webhookId"));
    return c.body(null, 204);
  });

  // POST through `write()` (review O3): it locks the project and writes an audit row.
  app.post(`${base}/:webhookId/secret`, async (c) => {
    const { w } = await write(c, deps, null);
    const a = await access(w, pathId(c, "projectId"));
    manage(a.caller);
    const secret = await webhooks.revealSecret(service, a.caller, a.target, pathId(c, "webhookId"));
    c.header("Cache-Control", "no-store");
    return c.json({ secret });
  });

  app.post(`${base}/:webhookId/rotate-secret`, async (c) => {
    const { w, body } = await write(c, deps, rotateWebhookSecretBody);
    const a = await access(w, pathId(c, "projectId"));
    manage(a.caller);
    const result = await webhooks.rotateSecret(
      service,
      a.caller,
      a.target,
      pathId(c, "webhookId"),
      body.keepPreviousForHours ?? WEBHOOK_LIMITS.rotateGraceHoursDefault,
    );
    c.header("Cache-Control", "no-store");
    return c.json(result);
  });

  app.post(`${base}/:webhookId/test`, async (c) => {
    const { w } = await write(c, deps, null);
    const a = await access(w, pathId(c, "projectId"));
    sending(a.caller);
    const webhookId = pathId(c, "webhookId");
    const deliveryId = await webhooks.queueTest(service, a.caller, a.target, webhookId);
    // No transaction is open while the request is in flight (≤ 11 s).
    await deps.webhooks.worker.deliverNow(deliveryId);
    const delivery = await webhooks.getDelivery(db, a.target, webhookId, deliveryId);
    const { payload: _p, responseExcerpt: _r, ...summary } = delivery;
    return c.json({ delivery: summary });
  });

  app.get(`${base}/:webhookId/deliveries`, async (c) => {
    const a = await access(await who(c, deps), pathId(c, "projectId"));
    const query = parseQuery(c, webhookDeliveriesQuery);
    return c.json(await webhooks.listDeliveries(db, a.target, pathId(c, "webhookId"), query));
  });

  app.get(`${base}/:webhookId/deliveries/:deliveryId`, async (c) => {
    const a = await access(await who(c, deps), pathId(c, "projectId"));
    const delivery = await webhooks.getDelivery(
      db,
      a.target,
      pathId(c, "webhookId"),
      pathId(c, "deliveryId"),
    );
    return c.json({ delivery });
  });

  app.post(`${base}/:webhookId/deliveries/:deliveryId/redeliver`, async (c) => {
    const { w } = await write(c, deps, null);
    const a = await access(w, pathId(c, "projectId"));
    sending(a.caller);
    const delivery = await webhooks.redeliver(
      service,
      a.caller,
      a.target,
      pathId(c, "webhookId"),
      pathId(c, "deliveryId"),
    );
    deps.webhooks.worker.poke();
    return c.json({ delivery }, 201);
  });

  return app;
}
