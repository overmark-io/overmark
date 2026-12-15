import { schema } from "@overmark/db";
import { ApiError } from "@overmark/shared";
import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { clientIp } from "../http/client-ip";
import type { V1Deps } from "../http/v1";
import { termsUrl } from "./notices";
import { type Polar, subscription } from "./polar";
import { applySubscription } from "./state";
import { verify } from "./verify";

const { billingEvent } = schema;
const events = new Set(["subscription.created", "subscription.updated", "subscription.revoked"]);
export function webhook(deps: V1Deps, polar: Polar) {
  const app = new Hono();
  const mail = {
    mailer: deps.mailer,
    publicUrl: deps.config.publicUrl,
    termsUrl: termsUrl(deps.config),
  };
  app.post(
    "/webhook",
    bodyLimit({
      maxSize: 256 * 1024,
      onError: () => {
        throw new ApiError("payload_too_large", "Webhook is too large.");
      },
    }),
    async (c) => {
      deps.limiter.hit("billingWebhookIp", clientIp(c, deps.config.trustedProxyHops) ?? "unknown");
      const raw = new Uint8Array(await c.req.arrayBuffer());
      const webhookId = verify(c.req.raw.headers, raw, polar.config.secret);
      if (!webhookId) throw new ApiError("forbidden", "Invalid webhook signature.");
      let payload: unknown;
      try {
        payload = JSON.parse(new TextDecoder().decode(raw));
      } catch {
        payload = null;
      }
      const event = payload && typeof payload === "object" ? payload : null;
      const type =
        event &&
        "type" in event &&
        typeof event.type === "string" &&
        /^[\w.-]{1,128}$/.test(event.type)
          ? event.type
          : "unknown";
      const parsed = subscription.safeParse(
        events.has(type) && event && "data" in event ? event.data : null,
      );
      if (events.has(type) && !parsed.success) {
        deps.logger.error(
          { type, paths: parsed.error.issues.map((issue) => issue.path.join(".")) },
          "Invalid Polar subscription event",
        );
      }
      const sub = parsed.data;
      try {
        await deps.db.transaction(async (tx) => {
          const [newEvent] = await tx
            .insert(billingEvent)
            .values({
              webhookId,
              type,
              outcome: "ignored",
              polarSubscriptionId: sub?.id,
              organizationId: sub?.metadata.organization_id,
            })
            .onConflictDoNothing()
            .returning({ id: billingEvent.webhookId });
          if (!newEvent || !sub) return;
          const outcome = await applySubscription(tx, sub, polar.config, deps.logger, mail);
          await tx
            .update(billingEvent)
            .set({ outcome })
            .where(eq(billingEvent.webhookId, webhookId));
        });
      } catch {
        deps.logger.error({ webhookId }, "Polar webhook transaction failed");
        return c.body(null, 500);
      }
      return c.body(null, 202);
    },
  );
  return app;
}
