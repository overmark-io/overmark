import { setTimeout as wait } from "node:timers/promises";
import { ApiError, ID_PATTERN } from "@overmark/shared";
import { z } from "zod";
import type { PolarConfig } from "../config";

const id = z.string().max(128).regex(ID_PATTERN);
const instant = z.iso.datetime({ offset: true });
const metadata = z.object({ organization_id: id.optional() });
export const subscription = z.object({
  id,
  created_at: instant,
  modified_at: instant.nullable(),
  metadata,
  product_id: id,
  status: z.enum([
    "incomplete",
    "incomplete_expired",
    "trialing",
    "active",
    "past_due",
    "canceled",
    "unpaid",
    "paused",
    "trial_ended",
  ]),
  current_period_end: instant.nullable(),
  cancel_at_period_end: z.boolean(),
  past_due_at: instant.nullable(),
  ended_at: instant.nullable(),
  customer: z.object({ external_id: id.nullable() }),
  /** Per period, after any discount, before tax, in minor units. Absent: mails use list prices. */
  amount: z.number().int().nonnegative().max(100_000_000).nullish(),
  currency: z
    .string()
    .regex(/^[a-z]{3}$/i)
    .transform((c) => c.toLowerCase())
    .nullish(),
});
export type Subscription = z.infer<typeof subscription>;
const hosted = z.url({ protocol: /^https$/ });
const checkout = z.object({
  id,
  metadata,
  subscription_id: id.nullable(),
  status: z.string(),
  external_customer_id: id.nullable(),
});
const unavailable = () =>
  new ApiError("billing_unavailable", "Polar could not complete this request. Try again shortly.");
export type Polar = ReturnType<typeof createPolar>;

/** Only parsed fields leave the client. Provider bodies, URLs and fetch errors may be sensitive. */
export function createPolar(config: PolarConfig, send: typeof fetch = fetch) {
  const base =
    config.env === "sandbox" ? "https://sandbox-api.polar.sh/v1" : "https://api.polar.sh/v1";
  async function call<T>(
    method: string,
    path: string,
    schema: z.ZodType<T>,
    body?: unknown,
  ): Promise<T> {
    try {
      for (let attempt = 0; attempt < 2; attempt++) {
        const response = await send(base + path, {
          method,
          redirect: "error",
          signal: AbortSignal.timeout(10000),
          headers: {
            Authorization: `Bearer ${config.token}`,
            "Polar-Version": "2026-10",
            "Content-Type": "application/json",
          },
          body: JSON.stringify(body),
        });
        if (response.ok) return schema.parse(await response.json());
        await response.body?.cancel();
        if (response.status !== 429 || attempt !== 0) break;
        const header = response.headers.get("Retry-After") ?? "1";
        const ms = /^\d+$/.test(header) ? Number(header) * 1000 : Date.parse(header) - Date.now();
        if (ms > 60000) break;
        await wait(Number.isFinite(ms) ? Math.max(0, ms) : 1000);
      }
    } catch {
      throw unavailable();
    }
    throw unavailable();
  }
  const subPath = (id: string) => `/subscriptions/${encodeURIComponent(id)}`;
  return {
    config,
    checkout: (input: {
      product: string;
      userId: string;
      email: string;
      ip: string | null;
      orgId: string;
      back: string;
    }) =>
      call("POST", "/checkouts/", z.object({ id: z.uuid(), url: hosted }), {
        products: [input.product],
        customer_email: input.email,
        external_customer_id: input.userId,
        customer_ip_address: input.ip,
        metadata: { organization_id: input.orgId },
        allow_trial: false,
        // Prices are the products' list prices; any discount is applied by us, never typed in.
        allow_discount_codes: false,
        return_url: input.back,
        success_url: `${input.back}?checkout_id={CHECKOUT_ID}`,
      }),
    session: (userId: string, back: string) =>
      call("POST", "/customer-sessions/", z.object({ customer_portal_url: hosted }), {
        external_customer_id: userId,
        return_url: back,
      }),
    getCheckout: (id: string) => call("GET", `/checkouts/${encodeURIComponent(id)}`, checkout),
    get: (id: string) => call("GET", subPath(id), subscription),
    change: (id: string, product: string, proration: "invoice" | "prorate") =>
      call("PATCH", subPath(id), subscription, {
        product_id: product,
        proration_behavior: proration,
      }),
    revoke: (id: string) => call("DELETE", subPath(id), subscription),
  };
}
