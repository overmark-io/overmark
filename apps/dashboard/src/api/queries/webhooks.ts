import type {
  WebhookDelivery,
  WebhookDeliveryDetail,
  WebhookDeliveryPage,
  WebhookEndpoint,
  WebhookList,
} from "@overmark/shared/types";
import { infiniteQueryOptions, queryOptions } from "@tanstack/react-query";
import { api } from "../client";
import { keys } from "../keys";

// Webhooks of a project (MCP and webhooks design §3.6, §4.2): the list, one endpoint, its
// deliveries (newest first, by cursor) and one delivery's payload. Secrets never go through
// these: reveal, create and rotate answers stay in the component that asked.

const STALE = 15_000;

export const webhooksQuery = (uid: string, projectId: string) =>
  queryOptions({
    enabled: Boolean(uid),
    queryKey: keys.webhooks(uid, projectId),
    queryFn: ({ signal }) =>
      api<WebhookList>("GET", `/projects/${projectId}/webhooks`, { signal }).then(
        (r) => r.webhooks,
      ),
    staleTime: STALE,
  });

export const webhookQuery = (uid: string, projectId: string, webhookId: string) =>
  queryOptions({
    enabled: Boolean(uid),
    queryKey: keys.webhook(uid, projectId, webhookId),
    queryFn: ({ signal }) =>
      api<{ webhook: WebhookEndpoint }>("GET", `/projects/${projectId}/webhooks/${webhookId}`, {
        signal,
      }).then((r) => r.webhook),
    staleTime: STALE,
  });

/** "all", "failed" or "pending" (the segmented filter). */
export type DeliveryFilter = "all" | "failed" | "pending";

export const DELIVERY_PAGE = 25;

export const deliveriesQuery = (
  uid: string,
  projectId: string,
  webhookId: string,
  filter: DeliveryFilter,
) =>
  infiniteQueryOptions({
    enabled: Boolean(uid),
    queryKey: keys.webhookDeliveries(uid, projectId, webhookId, filter),
    queryFn: ({ signal, pageParam }) =>
      api<WebhookDeliveryPage>("GET", `/projects/${projectId}/webhooks/${webhookId}/deliveries`, {
        signal,
        query: {
          status: filter === "all" ? undefined : filter,
          cursor: pageParam,
          limit: DELIVERY_PAGE,
        },
      }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    staleTime: 5_000,
    // Pending deliveries move on their own; look again while any is shown.
    refetchInterval: (query) =>
      query.state.data?.pages.some((p) =>
        p.items.some((d: WebhookDelivery) => d.status === "pending" || d.status === "sending"),
      )
        ? 5_000
        : false,
  });

export const deliveryQuery = (
  uid: string,
  projectId: string,
  webhookId: string,
  deliveryId: string,
) =>
  queryOptions({
    enabled: Boolean(uid),
    queryKey: keys.webhookDelivery(uid, projectId, webhookId, deliveryId),
    queryFn: ({ signal }) =>
      api<{ delivery: WebhookDeliveryDetail }>(
        "GET",
        `/projects/${projectId}/webhooks/${webhookId}/deliveries/${deliveryId}`,
        { signal },
      ).then((r) => r.delivery),
    staleTime: 5_000,
  });
