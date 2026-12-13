import type { CreateWebhookBody, UpdateWebhookBody } from "@overmark/shared";
import type { WebhookDelivery, WebhookEndpoint, WebhookWithSecret } from "@overmark/shared/types";
import { useQueryClient } from "@tanstack/react-query";
import { useMemo } from "react";
import { api } from "../../api/client";
import { keys } from "../../api/keys";
import { useSignedInMe } from "../../api/queries/me";
import { refreshAccessOn } from "../../lib/access";

// The webhook writes of a project (MCP and webhooks design §3.6) and what each does to the cache.
// Answers that carry a secret (create, reveal, rotate) hand it to the caller only: the cached
// endpoint never holds one.

export function useWebhookActions(projectId: string) {
  const me = useSignedInMe();
  const queryClient = useQueryClient();
  const uid = me.user.id;
  return useMemo(() => {
    const base = `/projects/${projectId}/webhooks`;
    const put = (webhook: WebhookEndpoint) => {
      queryClient.setQueryData<WebhookEndpoint>(keys.webhook(uid, projectId, webhook.id), webhook);
      queryClient.setQueryData<WebhookEndpoint[]>(keys.webhooks(uid, projectId), (prev) =>
        prev
          ? prev.some((w) => w.id === webhook.id)
            ? prev.map((w) => (w.id === webhook.id ? webhook : w))
            : [...prev, webhook]
          : prev,
      );
    };
    const refreshDeliveries = (webhookId: string) =>
      void queryClient.invalidateQueries({
        queryKey: keys.webhookDeliveries(uid, projectId, webhookId),
      });
    const run = async <T>(fn: () => Promise<T>): Promise<T> => {
      try {
        return await fn();
      } catch (error) {
        refreshAccessOn(queryClient, error);
        throw error;
      }
    };
    return {
      create: (body: CreateWebhookBody) =>
        run(async () => {
          const res = await api<WebhookWithSecret>("POST", base, { body });
          put(res.webhook);
          return res;
        }),
      update: (webhookId: string, body: UpdateWebhookBody) =>
        run(async () => {
          const res = await api<{ webhook: WebhookEndpoint }>("PATCH", `${base}/${webhookId}`, {
            body,
          });
          put(res.webhook);
          // Turning one off fails its pending deliveries (deviation A2-11).
          if (body.enabled !== undefined) refreshDeliveries(webhookId);
          return res.webhook;
        }),
      remove: (webhookId: string) =>
        run(async () => {
          await api("DELETE", `${base}/${webhookId}`);
          queryClient.setQueryData<WebhookEndpoint[]>(keys.webhooks(uid, projectId), (prev) =>
            prev?.filter((w) => w.id !== webhookId),
          );
          queryClient.removeQueries({ queryKey: keys.webhook(uid, projectId, webhookId) });
        }),
      reveal: (webhookId: string) =>
        run(() =>
          api<{ secret: string }>("POST", `${base}/${webhookId}/secret`).then((r) => r.secret),
        ),
      rotate: (webhookId: string, keepPreviousForHours: number) =>
        run(async () => {
          const res = await api<WebhookWithSecret>("POST", `${base}/${webhookId}/rotate-secret`, {
            body: { keepPreviousForHours },
          });
          put(res.webhook);
          return res.secret;
        }),
      sendTest: (webhookId: string) =>
        run(async () => {
          const res = await api<{ delivery: WebhookDelivery }>("POST", `${base}/${webhookId}/test`);
          refreshDeliveries(webhookId);
          return res.delivery;
        }),
      redeliver: (webhookId: string, deliveryId: string) =>
        run(async () => {
          const res = await api<{ delivery: WebhookDelivery }>(
            "POST",
            `${base}/${webhookId}/deliveries/${deliveryId}/redeliver`,
          );
          refreshDeliveries(webhookId);
          return res.delivery;
        }),
      /** The endpoint's counters change with every send; read them again. */
      refreshEndpoint: (webhookId: string) => {
        void queryClient.invalidateQueries({ queryKey: keys.webhook(uid, projectId, webhookId) });
        void queryClient.invalidateQueries({
          queryKey: keys.webhooks(uid, projectId),
          exact: true,
        });
      },
    };
  }, [projectId, uid, queryClient]);
}
