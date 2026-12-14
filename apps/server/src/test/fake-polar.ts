import { createHmac, randomUUID } from "node:crypto";
import { createPolar, type Subscription } from "../billing/polar";
import { billingEnv } from "./cloud";
import { type TestApp, testConfig } from "./harness";

export const endpoint = "/api/billing/polar/webhook";
export function postEvent(
  t: TestApp,
  data: unknown,
  webhookId: string = randomUUID(),
  type = "subscription.updated",
) {
  const body = JSON.stringify({
    type,
    data,
    api_version: "2026-10",
    timestamp: new Date().toISOString(),
  });
  const time = String(Math.floor(Date.now() / 1000));
  const signature = createHmac("sha256", billingEnv.POLAR_WEBHOOK_SECRET)
    .update(`${webhookId}.${time}.${body}`)
    .digest("base64");
  return t.request(endpoint, {
    method: "POST",
    body,
    headers: {
      "webhook-id": webhookId,
      "webhook-timestamp": time,
      "webhook-signature": `v1,${signature}`,
    },
  });
}
export function fixture(org: string, payer: string): Subscription {
  const now = new Date().toISOString();
  return {
    id: randomUUID(),
    metadata: { organization_id: org },
    customer: { external_id: payer },
    created_at: now,
    modified_at: null,
    product_id: billingEnv.POLAR_PRODUCT_STUDIO_MONTH,
    status: "active",
    cancel_at_period_end: false,
    current_period_end: new Date(Date.now() + 30 * 86400000).toISOString(),
    past_due_at: null,
    ended_at: null,
  };
}
export function fakePolar(sub: Subscription) {
  const config = testConfig(billingEnv).polar;
  if (!config) throw new Error("No Polar config");
  const calls: { method: string; path: string; body: Record<string, string>; headers: Headers }[] =
    [];
  const checkoutId = randomUUID();
  const fake = { calls, checkoutId, checkoutStatus: "succeeded", sub, fail: false, retry: false };
  const polar = createPolar(config, async (url, init) => {
    const path = String(url).replace("https://sandbox-api.polar.sh/v1", ""),
      method = init?.method ?? "GET";
    const body = JSON.parse(String(init?.body ?? "{}"));
    calls.push({ path, method, body, headers: new Headers(init?.headers) });
    if (fake.fail) return new Response("private-provider-body", { status: 500 });
    if (fake.retry) {
      fake.retry = false;
      return new Response(null, { status: 429, headers: { "Retry-After": "0" } });
    }
    if (path === "/checkouts/" && method === "POST")
      return Response.json({
        id: checkoutId,
        url: "https://sandbox.polar.sh/checkout-private",
        client_secret: "private",
      });
    if (path === `/checkouts/${checkoutId}`)
      return Response.json({
        id: checkoutId,
        metadata: sub.metadata,
        status: fake.checkoutStatus,
        subscription_id: sub.id,
        external_customer_id: sub.customer.external_id,
      });
    if (path === "/customer-sessions/" && method === "POST")
      return Response.json({ customer_portal_url: "https://sandbox.polar.sh/portal-private" });
    if (path === `/subscriptions/${sub.id}`) {
      if (method !== "GET")
        fake.sub = {
          ...fake.sub,
          modified_at: new Date(
            Date.parse(fake.sub.modified_at ?? fake.sub.created_at) + 1000,
          ).toISOString(),
          ...(method === "DELETE"
            ? { status: "canceled" as const }
            : { product_id: body.product_id }),
        };
      return Response.json(fake.sub);
    }
    return new Response(null, { status: 404 });
  });
  return { fake, polar };
}
