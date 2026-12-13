import { describe, expect, it } from "vitest";
import {
  createWebhookBody,
  rotateWebhookSecretBody,
  updateWebhookBody,
  WEBHOOK_DEFAULT_EVENTS,
  WEBHOOK_EVENTS,
  webhookDeliveriesQuery,
} from "./webhooks";

describe("webhook schemas", () => {
  it("events: the six, defaults a subset", () => {
    expect(WEBHOOK_EVENTS).toHaveLength(6);
    for (const e of WEBHOOK_DEFAULT_EVENTS) expect(WEBHOOK_EVENTS).toContain(e);
  });

  it("create: 1–6 unique known events, URL ≤ 2048, single-line description ≤ 100, nothing else", () => {
    const ok = { url: "https://x.test/h", events: ["comment.created"] };
    expect(createWebhookBody.safeParse(ok).success).toBe(true);
    expect(createWebhookBody.safeParse({ ...ok, description: "CI\nbot" }).success).toBe(false);
    expect(createWebhookBody.safeParse({ ...ok, description: "d".repeat(101) }).success).toBe(
      false,
    );
    expect(createWebhookBody.safeParse({ ...ok, events: [] }).success).toBe(false);
    expect(
      createWebhookBody.safeParse({ ...ok, events: ["comment.created", "comment.created"] })
        .success,
    ).toBe(false);
    expect(createWebhookBody.safeParse({ ...ok, events: ["comment.mentioned"] }).success).toBe(
      false,
    );
    expect(
      createWebhookBody.safeParse({ ...ok, url: `https://x.test/${"a".repeat(2048)}` }).success,
    ).toBe(false);
    expect(createWebhookBody.safeParse({ ...ok, secret: "mine" }).success).toBe(false);
  });

  it("update needs at least one field", () => {
    expect(updateWebhookBody.safeParse({}).success).toBe(false);
    expect(updateWebhookBody.safeParse({ enabled: false }).success).toBe(true);
    expect(updateWebhookBody.safeParse({ description: null }).success).toBe(true);
  });

  it("rotate takes 0–72 hours", () => {
    expect(rotateWebhookSecretBody.safeParse({}).success).toBe(true);
    expect(rotateWebhookSecretBody.safeParse({ keepPreviousForHours: 0 }).success).toBe(true);
    expect(rotateWebhookSecretBody.safeParse({ keepPreviousForHours: 72 }).success).toBe(true);
    expect(rotateWebhookSecretBody.safeParse({ keepPreviousForHours: 73 }).success).toBe(false);
    expect(rotateWebhookSecretBody.safeParse({ keepPreviousForHours: 1.5 }).success).toBe(false);
  });

  it("deliveries query: a comma list of statuses, limit ≤ 50", () => {
    expect(webhookDeliveriesQuery.parse({ status: "failed,pending" }).status).toEqual([
      "failed",
      "pending",
    ]);
    expect(webhookDeliveriesQuery.safeParse({ status: "sending" }).success).toBe(false);
    expect(webhookDeliveriesQuery.safeParse({ limit: "51" }).success).toBe(false);
    expect(webhookDeliveriesQuery.parse({ limit: "10" }).limit).toBe(10);
  });
});
