import type {
  WebhookDelivery,
  WebhookEndpoint,
  WebhookEvent,
  WebhookEventType,
} from "@overmark/shared/types";
import { relativeTime } from "../../lib/time";

// Words for webhook endpoints and deliveries (MCP and webhooks design §4.2). Pure, so the list,
// the detail screen and the tests read the same text.

export const EVENT_LABELS: Record<WebhookEventType, string> = {
  "comment.created": "Comment created",
  "comment.updated": "Comment changed (text, status, assignee, screenshot)",
  "comment.deleted": "Comment deleted",
  "reply.created": "Reply created",
  "reply.updated": "Reply edited",
  "reply.deleted": "Reply deleted",
  "webhook.test": "Test event",
};

export type Tone = "success" | "warning" | "destructive" | "neutral";

/** The status chip of an endpoint. */
export function endpointStatus(
  w: Pick<WebhookEndpoint, "enabled" | "disabledReason" | "failingSince">,
  now = Date.now(),
): { label: string; tone: Tone } {
  if (w.enabled) {
    if (w.failingSince) {
      return { label: `Failing since ${relativeTime(w.failingSince, now)}`, tone: "warning" };
    }
    return { label: "Active", tone: "success" };
  }
  if (w.disabledReason === "failing") return { label: "Disabled: failing", tone: "destructive" };
  if (w.disabledReason === "gone") {
    return { label: "Disabled: endpoint answered 410", tone: "destructive" };
  }
  return { label: "Disabled", tone: "neutral" };
}

/** The word for a delivery's state; a pending one that was tried already is retrying. */
export function deliveryWord(d: Pick<WebhookDelivery, "status" | "attempts">): string {
  switch (d.status) {
    case "delivered":
      return "Delivered";
    case "failed":
      return "Failed";
    case "sending":
      return "Sending";
    default:
      return d.attempts > 0 ? "Retrying" : "Pending";
  }
}

/** The toast after "Send test event". */
export function testResult(
  d: Pick<WebhookDelivery, "status" | "responseStatus" | "responseMs" | "lastError">,
): string {
  const ms = d.responseMs === null ? "" : ` in ${d.responseMs} ms`;
  if (d.status === "delivered") return `Test delivered: ${d.responseStatus ?? "2xx"}${ms}`;
  if (d.responseStatus !== null)
    return `Test failed: the endpoint answered ${d.responseStatus}${ms}`;
  return `Test failed: ${d.lastError ?? "no answer"}`;
}

/**
 * A long URL shortened in the middle, so both the host and the end of the path stay readable
 * (the full one goes in `title`).
 */
export function middleTruncate(text: string, max = 64): string {
  const chars = [...text];
  if (chars.length <= max) return text;
  const keep = max - 1;
  const head = Math.ceil(keep * 0.6);
  const tail = keep - head;
  return `${chars.slice(0, head).join("")}…${chars.slice(chars.length - tail).join("")}`;
}

/** The URL's host (what delete asks to type), or the whole text if it doesn't parse. */
export function hostOf(url: string): string {
  try {
    return new URL(url).host || url;
  } catch {
    return url;
  }
}

/** Events in the order of `WEBHOOK_EVENTS`, whatever order they were picked in. */
export function sortEvents(events: readonly WebhookEvent[], order: readonly WebhookEvent[]) {
  return order.filter((e) => events.includes(e));
}

/** Rotation grace choices, in hours (design §4.2: Immediately / 1 h / 24 h / 72 h). */
export const GRACE_OPTIONS = [
  { value: "0", label: "Immediately" },
  { value: "1", label: "After 1 hour" },
  { value: "24", label: "After 24 hours" },
  { value: "72", label: "After 72 hours" },
] as const;
