import { z } from "zod";
import { WEBHOOK_LIMITS } from "./limits";
import { singleLine } from "./text";

// Webhooks (MCP and webhooks design §3.6): events, request bodies and the response shapes of
// `/projects/:projectId/webhooks`. The types are re-exported type-only from `types.ts`.

export { WEBHOOK_LIMITS };

export const WEBHOOK_EVENTS = [
  "comment.created",
  "comment.updated",
  "comment.deleted",
  "reply.created",
  "reply.updated",
  "reply.deleted",
] as const;

export type WebhookEvent = (typeof WEBHOOK_EVENTS)[number];

/** Checked for a new endpoint in the dashboard (owner decision 4). */
export const WEBHOOK_DEFAULT_EVENTS: readonly WebhookEvent[] = [
  "comment.created",
  "comment.updated",
  "reply.created",
];

export type WebhookEventType = WebhookEvent | "webhook.test";

export type WebhookDisabledReason = "failing" | "gone" | "manual";
export type WebhookDeliveryStatus = "pending" | "sending" | "delivered" | "failed";

export interface WebhookEndpoint {
  id: string;
  projectId: string;
  url: string;
  description: string | null;
  events: WebhookEvent[];
  /** `whsec_` and the first 6 characters, for display. */
  secretStart: string;
  /** While set, deliveries carry a second signature with the previous secret. */
  previousSecretExpiresAt: string | null;
  enabled: boolean;
  disabledReason: WebhookDisabledReason | null;
  disabledAt: string | null;
  consecutiveFailures: number;
  failingSince: string | null;
  lastSuccessAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface WebhookDelivery {
  id: string;
  /** Sent as `webhook-id`; the same on retries and redeliveries, so receivers can dedupe. */
  messageId: string;
  eventType: WebhookEventType;
  status: WebhookDeliveryStatus;
  attempts: number;
  /** When a pending delivery is tried next; null once it is finished. */
  nextAttemptAt: string | null;
  lastAttemptAt: string | null;
  responseStatus: number | null;
  responseMs: number | null;
  lastError: string | null;
  isTest: boolean;
  redeliveryOf: string | null;
  createdAt: string;
  deliveredAt: string | null;
}

export interface WebhookDeliveryDetail extends WebhookDelivery {
  /** The signed body, pretty-printed. */
  payload: string;
  responseExcerpt: string | null;
}

/** `GET /projects/:projectId/webhooks`. */
export interface WebhookList {
  webhooks: WebhookEndpoint[];
}

/** `POST /projects/:projectId/webhooks` (201) and `POST …/rotate-secret`. */
export interface WebhookWithSecret {
  webhook: WebhookEndpoint;
  /** The clear `whsec_…` secret. */
  secret: string;
}

/** `GET …/deliveries`: newest first. */
export interface WebhookDeliveryPage {
  items: WebhookDelivery[];
  nextCursor: string | null;
}

const webhookEvents = z
  .array(z.enum(WEBHOOK_EVENTS))
  .min(1)
  .max(WEBHOOK_EVENTS.length)
  .refine((list) => new Set(list).size === list.length, { message: "must not repeat an event" });

const webhookUrl = z.string().trim().min(1).max(WEBHOOK_LIMITS.urlMax);
const webhookDescription = singleLine(WEBHOOK_LIMITS.descriptionMax).nullable();

export const createWebhookBody = z
  .object({
    url: webhookUrl,
    description: webhookDescription.optional(),
    events: webhookEvents,
  })
  .strict();

export type CreateWebhookBody = z.infer<typeof createWebhookBody>;

export const updateWebhookBody = z
  .object({
    url: webhookUrl.optional(),
    description: webhookDescription.optional(),
    events: webhookEvents.optional(),
    enabled: z.boolean().optional(),
  })
  .strict()
  .refine((b) => Object.values(b).some((v) => v !== undefined), {
    message: "change at least one field",
  });

export type UpdateWebhookBody = z.infer<typeof updateWebhookBody>;

export const rotateWebhookSecretBody = z
  .object({
    keepPreviousForHours: z
      .number()
      .int()
      .min(0)
      .max(WEBHOOK_LIMITS.rotateGraceHoursMax)
      .optional(),
  })
  .strict();

export type RotateWebhookSecretBody = z.infer<typeof rotateWebhookSecretBody>;

const DELIVERY_FILTER = ["pending", "delivered", "failed"] as const;

export const webhookDeliveriesQuery = z
  .object({
    /** Comma list of `pending`, `delivered`, `failed` (`pending` includes `sending`). */
    status: z
      .string()
      .max(40)
      .transform((value, ctx) => {
        const parts = [...new Set(value.split(",").map((s) => s.trim()))];
        for (const p of parts) {
          if (!(DELIVERY_FILTER as readonly string[]).includes(p)) {
            ctx.addIssue({ code: "custom", message: "must be pending, delivered or failed" });
            return z.NEVER;
          }
        }
        return parts as (typeof DELIVERY_FILTER)[number][];
      })
      .optional(),
    cursor: z.string().max(200).optional(),
    limit: z.coerce.number().int().min(1).max(WEBHOOK_LIMITS.deliveriesMax).optional(),
  })
  .strict();

export type WebhookDeliveriesQuery = z.infer<typeof webhookDeliveriesQuery>;
