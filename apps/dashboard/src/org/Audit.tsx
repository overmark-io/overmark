import type { AuditEntry } from "@overmark/shared/types";
import { useInfiniteQuery } from "@tanstack/react-query";
import { ChevronRight, ScrollText } from "lucide-react";
import { Fragment, useState } from "react";
import { Button } from "#components/button";
import { CodeValue } from "#components/code-value";
import { PersonAvatar } from "#components/person-avatar";
import { ErrorBlock } from "#components/states";
import { TableSkeleton } from "#components/table-skeleton";
import { Time } from "#components/time";
import { Badge } from "#components/ui/badge";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia } from "#components/ui/empty";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "#components/ui/table";
import { cn } from "#lib/utils";
import { useSignedInMe } from "../api/queries/me";
import { auditQuery } from "../api/queries/settings";
import { actorChip, auditSentence, metaRows, targetWord } from "../lib/audit";
import type { CurrentOrg } from "../shell/current";

// Audit log: a framed table of When (mono, tabular), Who (avatar and name), What. The target is
// part of the "What" sentence; a row with details expands in place (a disclosure button in the
// row, not a per-row "Details" link). Who, what and the details are text; `meta` and the address
// only inside the expanded row.

export function AuditSection({ org }: { org: CurrentOrg }) {
  return <AuditLog scope="org" id={org.id} />;
}

export function AuditLog({ scope, id }: { scope: "org" | "instance"; id: string }) {
  const me = useSignedInMe();
  const query = useInfiniteQuery(auditQuery(me.user.id, scope, id));
  if (query.isPending) return <TableSkeleton rows={6} columns={3} phoneRow={69} />;
  if (query.isError)
    return (
      <ErrorBlock
        onRetry={() => void query.refetch()}
        error={query.error}
        retrying={query.isFetching}
      />
    );
  const items = query.data.pages.flatMap((p) => p.items);
  if (items.length === 0) {
    return (
      <Empty framed className="py-10">
        <EmptyMedia>
          <ScrollText strokeWidth={1.5} />
        </EmptyMedia>
        <EmptyHeader>
          <EmptyDescription>Nothing recorded yet.</EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }
  return (
    <div className="flex flex-col gap-3">
      <Table framed className="max-sm:[&_th:first-child]:w-24">
        <TableHeader>
          <TableRow>
            <TableHead scope="col" className="w-36 max-sm:w-24">
              When
            </TableHead>
            <TableHead scope="col" className="w-[30%] max-sm:hidden">
              Who
            </TableHead>
            <TableHead scope="col">What</TableHead>
            <TableHead scope="col" className="w-12">
              <span className="sr-only">Details</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {items.map((e) => (
            <AuditRow key={e.id} entry={e} />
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
    </div>
  );
}

/** "created an API key" plus the target when the sentence does not already name it (N9). */
function whatText(entry: AuditEntry): { sentence: string | null; target: string | null } {
  const sentence = auditSentence(entry);
  const target = entry.targetType ? targetWord(entry.targetType) : null;
  if (!sentence) return { sentence: null, target };
  const named = target && sentence.toLowerCase().includes(target.toLowerCase());
  return { sentence, target: named || !target ? null : target };
}

function Who({ entry }: { entry: AuditEntry }) {
  const chip = actorChip(entry);
  return (
    <span className="flex min-w-0 items-center gap-2">
      <PersonAvatar name={entry.actorLabel} seed={entry.actorId ?? undefined} size="xs" />
      <span className="name min-w-0 text-control" dir="auto" title={entry.actorLabel}>
        {entry.actorLabel}
      </span>
      {chip ? <Badge variant="outline">{chip}</Badge> : null}
      {entry.via === "instance" ? <Badge variant="warning">Instance admin</Badge> : null}
    </span>
  );
}

function AuditRow({ entry }: { entry: AuditEntry }) {
  const [open, setOpen] = useState(false);
  const { sentence, target } = whatText(entry);
  const rows = metaRows(entry.meta);
  const expandable = rows.length > 0 || Boolean(entry.ip);
  const detailsId = `audit-${entry.id}`;
  return (
    <Fragment>
      <TableRow className={cn(open && "border-b-0")}>
        <TableCell className="align-top font-mono text-code whitespace-nowrap text-muted-foreground tabular-nums sm:pt-3 max-sm:py-3">
          <Time iso={entry.createdAt} />
        </TableCell>
        <TableCell className="align-top max-sm:hidden sm:max-w-0 sm:pt-2.5">
          <Who entry={entry} />
        </TableCell>
        <TableCell className="align-top max-sm:py-3 sm:pt-3">
          <div className="flex min-w-0 flex-col gap-0.5">
            <span className="sm:hidden">
              <Who entry={entry} />
            </span>
            <span className="[overflow-wrap:anywhere]">
              {sentence ? sentence : <span className="font-mono text-code">{entry.action}</span>}
              {target ? <span className="text-muted-foreground"> · {target}</span> : null}
            </span>
          </div>
        </TableCell>
        <TableCell className="w-12 py-1 text-right align-top">
          {expandable ? (
            <Button
              variant="ghost"
              size="icon"
              aria-expanded={open}
              aria-controls={detailsId}
              aria-label="Details"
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
          ) : null}
        </TableCell>
      </TableRow>
      {open ? (
        <TableRow id={detailsId}>
          <TableCell colSpan={4} className="h-auto pt-0 pb-4">
            <dl className="m-0 grid grid-cols-[max-content_minmax(0,1fr)] gap-x-4 gap-y-2 sm:pl-36 max-sm:grid-cols-1 max-sm:gap-y-1">
              {rows.map((r) => (
                <div key={r.key} className="contents">
                  <dt className="pt-1.5 font-mono text-code text-muted-foreground [overflow-wrap:anywhere]">
                    {r.key}
                  </dt>
                  <dd className="m-0 min-w-0">
                    <CodeValue>{r.value}</CodeValue>
                  </dd>
                </div>
              ))}
              {entry.ip ? (
                <div className="contents">
                  <dt className="pt-1.5 font-mono text-code text-muted-foreground">address</dt>
                  <dd className="m-0 min-w-0">
                    <CodeValue>{entry.ip}</CodeValue>
                  </dd>
                </div>
              ) : null}
            </dl>
          </TableCell>
        </TableRow>
      ) : null}
    </Fragment>
  );
}
