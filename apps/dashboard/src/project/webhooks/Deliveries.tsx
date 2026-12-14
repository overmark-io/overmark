import type { WebhookDelivery } from "@overmark/shared/types";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { ChevronRight, CircleCheck, CircleX, Clock } from "lucide-react";
import { Fragment, useState } from "react";
import { Button } from "#components/button";
import { CodeValue } from "#components/code-value";
import { Note } from "#components/note";
import { ErrorBlock, Skeleton } from "#components/states";
import { TableSkeleton } from "#components/table-skeleton";
import { Time } from "#components/time";
import { useToast } from "#components/toast";
import { Badge } from "#components/ui/badge";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "#components/ui/table";
import { ToggleGroup, ToggleGroupItem } from "#components/ui/toggle-group";
import { cn } from "#lib/utils";
import { messageFor } from "../../api/messages";
import { useSignedInMe } from "../../api/queries/me";
import { type DeliveryFilter, deliveriesQuery, deliveryQuery } from "../../api/queries/webhooks";
import { useWriteProps } from "../../shell/billing-access";
import { deliveryWord } from "./format";
import { useWebhookActions } from "./use-webhooks";

// Recent deliveries of one endpoint (MCP and webhooks design §4.2): newest first, filtered All /
// Failed / Pending, "Load more" by cursor. A row expands to its payload, the response excerpt,
// the last error and the next attempt, and offers Redeliver once it is finished. Payloads and
// responses are text in a code surface, never markup.

const FILTERS: { value: DeliveryFilter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "failed", label: "Failed" },
  { value: "pending", label: "Pending" },
];

export function Deliveries({
  projectId,
  webhookId,
  enabled,
}: {
  projectId: string;
  webhookId: string;
  enabled: boolean;
}) {
  const me = useSignedInMe();
  const [filter, setFilter] = useState<DeliveryFilter>("all");
  const query = useInfiniteQuery(deliveriesQuery(me.user.id, projectId, webhookId, filter));
  const items = query.data?.pages.flatMap((p) => p.items) ?? [];
  return (
    <div className="flex flex-col gap-3">
      <div className="max-w-[320px]">
        <ToggleGroup
          type="multiple"
          value={[filter]}
          onValueChange={() => {}}
          aria-label="Show deliveries"
        >
          {FILTERS.map((f) => (
            <ToggleGroupItem key={f.value} value={f.value} onClick={() => setFilter(f.value)}>
              {f.label}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      </div>
      {query.isPending ? (
        <TableSkeleton rows={3} columns={5} phoneRow={69} />
      ) : query.isError ? (
        <ErrorBlock
          onRetry={() => void query.refetch()}
          error={query.error}
          retrying={query.isFetching}
          inline
        />
      ) : items.length === 0 ? (
        <p className="rounded-lg bg-muted px-4 py-3 text-muted-foreground">
          {filter === "all"
            ? "Nothing sent yet. Send a test event to see one here."
            : filter === "failed"
              ? "No failed deliveries."
              : "Nothing waiting to be sent."}
        </p>
      ) : (
        <>
          <Table framed className="max-sm:[&_.wide]:hidden">
            <TableHeader>
              <TableRow>
                <TableHead scope="col">Status</TableHead>
                <TableHead scope="col">Event</TableHead>
                <TableHead scope="col" className="wide">
                  HTTP
                </TableHead>
                <TableHead scope="col" className="wide text-right">
                  Time
                </TableHead>
                <TableHead scope="col" className="wide text-right">
                  Attempts
                </TableHead>
                <TableHead scope="col" className="wide">
                  When
                </TableHead>
                <TableHead scope="col" className="w-12">
                  <span className="sr-only">Details</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {items.map((d) => (
                <DeliveryRow
                  key={d.id}
                  delivery={d}
                  projectId={projectId}
                  webhookId={webhookId}
                  endpointEnabled={enabled}
                />
              ))}
            </TableBody>
          </Table>
          <div className="flex items-center justify-between gap-3">
            <p className="text-meta text-muted-foreground tabular-nums">Showing {items.length}</p>
            {query.hasNextPage ? (
              <Button
                variant="secondary"
                onClick={() => void query.fetchNextPage()}
                pending={query.isFetchingNextPage}
                pendingLabel="Loading…"
              >
                Load more
              </Button>
            ) : null}
          </div>
        </>
      )}
    </div>
  );
}

function StatusIcon({ status }: { status: WebhookDelivery["status"] }) {
  if (status === "delivered")
    return (
      <CircleCheck size={16} strokeWidth={1.5} aria-hidden="true" className="flex-none text-ok" />
    );
  if (status === "failed")
    return (
      <CircleX
        size={16}
        strokeWidth={1.5}
        aria-hidden="true"
        className="flex-none text-destructive"
      />
    );
  return (
    <Clock size={16} strokeWidth={1.5} aria-hidden="true" className="flex-none text-warn-strong" />
  );
}

function DeliveryRow({
  delivery: d,
  projectId,
  webhookId,
  endpointEnabled,
}: {
  delivery: WebhookDelivery;
  projectId: string;
  webhookId: string;
  endpointEnabled: boolean;
}) {
  const [open, setOpen] = useState(false);
  const detailsId = `delivery-${d.id}`;
  return (
    <Fragment>
      <TableRow className={cn(open && "border-b-0")} data-delivery={d.id}>
        <TableCell className="whitespace-nowrap">
          <span className="inline-flex items-center gap-1.5">
            <StatusIcon status={d.status} />
            {deliveryWord(d)}
          </span>
          <span className="block text-meta text-muted-foreground sm:hidden">
            <Time iso={d.lastAttemptAt ?? d.createdAt} />
          </span>
        </TableCell>
        <TableCell>
          <span className="flex min-w-0 flex-wrap items-center gap-1.5">
            <span className="font-mono text-code whitespace-nowrap">{d.eventType}</span>
            {d.isTest ? <Badge variant="outline">Test</Badge> : null}
            {d.redeliveryOf ? <Badge variant="outline">Redelivery</Badge> : null}
          </span>
        </TableCell>
        <TableCell className="wide whitespace-nowrap tabular-nums">
          {d.responseStatus === null ? (
            <span className="text-muted-foreground">—</span>
          ) : (
            <Badge
              variant={
                d.responseStatus >= 200 && d.responseStatus < 300 ? "success" : "destructive"
              }
              className="font-mono font-normal"
            >
              {d.responseStatus}
            </Badge>
          )}
        </TableCell>
        <TableCell className="wide whitespace-nowrap text-right text-muted-foreground tabular-nums">
          {d.responseMs === null ? "—" : `${d.responseMs} ms`}
        </TableCell>
        <TableCell className="wide whitespace-nowrap text-right tabular-nums">
          {d.attempts}
        </TableCell>
        <TableCell className="wide whitespace-nowrap text-muted-foreground">
          <Time iso={d.lastAttemptAt ?? d.createdAt} />
        </TableCell>
        <TableCell className="w-12 py-1 text-right">
          <Button
            variant="ghost"
            size="icon"
            aria-expanded={open}
            aria-controls={open ? detailsId : undefined}
            aria-label={`Details of ${d.eventType} ${deliveryWord(d).toLowerCase()}`}
            onClick={() => setOpen((o) => !o)}
          >
            <ChevronRight
              strokeWidth={1.5}
              aria-hidden="true"
              className={cn(
                "transition-transform duration-[120ms] ease-(--ease)",
                open && "rotate-90",
              )}
            />
          </Button>
        </TableCell>
      </TableRow>
      {open ? (
        <TableRow id={detailsId}>
          <TableCell colSpan={7} className="h-auto pt-0 pb-4">
            <DeliveryDetail
              delivery={d}
              projectId={projectId}
              webhookId={webhookId}
              endpointEnabled={endpointEnabled}
            />
          </TableCell>
        </TableRow>
      ) : null}
    </Fragment>
  );
}

function DeliveryDetail({
  delivery: d,
  projectId,
  webhookId,
  endpointEnabled,
}: {
  delivery: WebhookDelivery;
  projectId: string;
  webhookId: string;
  endpointEnabled: boolean;
}) {
  const writeProps = useWriteProps();
  const me = useSignedInMe();
  const query = useQuery(deliveryQuery(me.user.id, projectId, webhookId, d.id));
  const actions = useWebhookActions(projectId);
  const toast = useToast();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const finished = d.status === "delivered" || d.status === "failed";
  const redeliver = async () => {
    if (pending) return;
    setPending(true);
    setError(null);
    try {
      await actions.redeliver(webhookId, d.id);
      toast("Queued for redelivery");
    } catch (e) {
      setError(messageFor(e));
    } finally {
      setPending(false);
    }
  };
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <dl className="m-0 grid grid-cols-[max-content_minmax(0,1fr)] gap-x-4 gap-y-2 max-sm:grid-cols-1 max-sm:gap-y-1">
        <dt className="text-meta text-muted-foreground">Message id</dt>
        <dd className="m-0 min-w-0 font-mono text-code [overflow-wrap:anywhere]">{d.messageId}</dd>
        {d.lastError ? (
          <>
            <dt className="text-meta text-muted-foreground">Last error</dt>
            <dd className="m-0 min-w-0 [overflow-wrap:anywhere]">{d.lastError}</dd>
          </>
        ) : null}
        {d.nextAttemptAt && !finished ? (
          <>
            <dt className="text-meta text-muted-foreground">Next attempt</dt>
            <dd className="m-0">
              <Time iso={d.nextAttemptAt} />
            </dd>
          </>
        ) : null}
        <dt className="pt-1.5 text-meta text-muted-foreground">Payload</dt>
        <dd className="m-0 min-w-0">
          {query.isPending ? (
            <Skeleton className="h-24 w-full" />
          ) : query.isError ? (
            <span className="text-muted-foreground">Couldn’t load the payload.</span>
          ) : (
            <CodeValue copyLabel="Copy payload" maxHeight="max-h-72">
              {query.data.payload}
            </CodeValue>
          )}
        </dd>
        {query.data?.responseExcerpt ? (
          <>
            <dt className="pt-1.5 text-meta text-muted-foreground">Response</dt>
            <dd className="m-0 min-w-0">
              <CodeValue maxHeight="max-h-40">{query.data.responseExcerpt}</CodeValue>
            </dd>
          </>
        ) : null}
      </dl>
      {finished ? (
        <div className="flex flex-wrap items-center gap-3">
          <Button
            variant="secondary"
            size="sm"
            onClick={redeliver}
            pending={pending}
            pendingLabel="Queuing…"
            disabled={!endpointEnabled}
            {...writeProps}
          >
            Redeliver
          </Button>
          {!endpointEnabled ? (
            <span className="text-meta text-muted-foreground">
              Turn the webhook on to redeliver.
            </span>
          ) : null}
        </div>
      ) : null}
      {error ? (
        <Note tone="error" role="alert">
          {error}
        </Note>
      ) : null}
    </div>
  );
}
