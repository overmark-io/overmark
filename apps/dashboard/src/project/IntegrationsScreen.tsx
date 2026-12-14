import { WEBHOOK_LIMITS } from "@overmark/shared/limits";
import type { WebhookEndpoint } from "@overmark/shared/types";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { Bot } from "lucide-react";
import { useState } from "react";
import { Button } from "#components/button";
import { PageBody, PageFrame, PageHeader, SettingsSection } from "#components/page-header";
import { ResponsiveTable } from "#components/responsive-table";
import { ErrorBlock, NoAccess } from "#components/states";
import { TableSkeleton } from "#components/table-skeleton";
import { Time } from "#components/time";
import { Badge } from "#components/ui/badge";
import { Button as UiButton } from "#components/ui/button";
import { Card } from "#components/ui/card";
import { SettingsRow } from "#components/ui/settings-row";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "#components/ui/table";
import { useSignedInMe } from "../api/queries/me";
import { webhooksQuery } from "../api/queries/webhooks";
import { useWriteProps } from "../shell/billing-access";
import { useCurrentOrg } from "../shell/current";
import { useProject } from "./project-context";
import { CreateWebhookDialog } from "./webhooks/CreateWebhookDialog";
import { endpointStatus, middleTruncate } from "./webhooks/format";
import { STANDARD_WEBHOOKS_URL } from "./webhooks/SecretValue";

// Integrations, `can.webhooks`: the project's webhook endpoints in a framed table, and one row
// leading to the organization's Agents (MCP). No category tabs, search or app grid: there are two
// integrations. Each row opens the endpoint's page; "Add endpoint" stops at the per-project
// limit. URLs and descriptions are text.

export function IntegrationsScreen() {
  const { data } = useProject();
  if (!data.can.webhooks) return <NoAccess who={data.organizationName} />;
  return (
    <PageFrame>
      {/* The tab names the screen, as on Install, People and Settings (review S6). */}
      <PageHeader title="Integrations" titleHidden />
      <PageBody width="table">
        <WebhooksSection projectId={data.project.id} />
        <AgentsRow orgId={data.project.organizationId} />
      </PageBody>
    </PageFrame>
  );
}

/** The org's Agents (MCP) screen, one row: MCP keys belong to the organization, not the project. */
function AgentsRow({ orgId }: { orgId: string }) {
  const current = useCurrentOrg();
  const canOpen = current?.id === orgId && Boolean(current.can?.apiKeys);
  return (
    <SettingsSection title="Agents (MCP)">
      <Card>
        <SettingsRow
          control="auto"
          label={
            <span className="flex items-center gap-2.5">
              <span
                aria-hidden="true"
                className="flex size-6 flex-none items-center justify-center rounded-sm bg-muted text-faint"
              >
                <Bot size={16} strokeWidth={1.5} />
              </span>
              Coding agents
            </span>
          }
          description={
            canOpen
              ? "Claude Code, Cursor and others read, reply to and resolve comments over MCP with an organization API key."
              : "Claude Code, Cursor and others connect over MCP with an organization API key. An organization admin sets them up."
          }
        >
          {canOpen ? (
            <UiButton variant="secondary" asChild>
              <Link to="/o/$orgId/settings/$section" params={{ orgId, section: "agents" }}>
                Set up agents
              </Link>
            </UiButton>
          ) : null}
        </SettingsRow>
      </Card>
    </SettingsSection>
  );
}

function WebhooksSection({ projectId }: { projectId: string }) {
  const writeProps = useWriteProps();
  const me = useSignedInMe();
  const navigate = useNavigate();
  const query = useQuery(webhooksQuery(me.user.id, projectId));
  const [creating, setCreating] = useState(false);
  const rows = query.data ?? [];
  const full = rows.length >= WEBHOOK_LIMITS.perProject;
  const openDetail = (webhookId: string) =>
    void navigate({
      to: "/p/$projectId/integrations/webhooks/$webhookId",
      params: { projectId, webhookId },
    });
  return (
    <SettingsSection
      title="Webhooks"
      description="Send this project’s comment events to other tools: Overmark posts them to these addresses as signed JSON."
      aside={
        <div className="flex flex-col items-end gap-1">
          <Button
            onClick={() => setCreating(true)}
            disabled={full || !query.isSuccess}
            {...writeProps}
            aria-describedby={full ? "webhooks-full" : undefined}
          >
            Add endpoint
          </Button>
          {full ? (
            <span id="webhooks-full" className="text-meta text-muted-foreground">
              {WEBHOOK_LIMITS.perProject} endpoints is the most a project can have.
            </span>
          ) : null}
        </div>
      }
    >
      {query.isPending ? (
        <TableSkeleton rows={2} columns={4} twoLine phoneRow={113} />
      ) : query.isError ? (
        <ErrorBlock
          onRetry={() => void query.refetch()}
          error={query.error}
          retrying={query.isFetching}
          inline
        />
      ) : rows.length === 0 ? (
        <p className="rounded-lg bg-muted px-4 py-3 text-muted-foreground">
          No webhooks. Add an endpoint to send comment events to Slack, n8n, your CI or your own
          service. Requests are signed the{" "}
          <a
            href={STANDARD_WEBHOOKS_URL}
            target="_blank"
            rel="noreferrer noopener"
            className="text-brand underline decoration-[color-mix(in_oklch,currentColor_40%,transparent)] underline-offset-[3px] hover:decoration-current"
          >
            Standard Webhooks
          </a>{" "}
          way.
        </p>
      ) : (
        <ResponsiveTable>
          <TableHeader>
            <TableRow>
              <TableHead scope="col">Endpoint</TableHead>
              <TableHead scope="col">Events</TableHead>
              <TableHead scope="col">Status</TableHead>
              <TableHead scope="col" className="text-right">
                Last success
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((w) => (
              <WebhookRow key={w.id} webhook={w} projectId={projectId} />
            ))}
          </TableBody>
        </ResponsiveTable>
      )}
      <CreateWebhookDialog
        open={creating}
        onClose={() => setCreating(false)}
        projectId={projectId}
        onOpenDetail={openDetail}
      />
    </SettingsSection>
  );
}

function WebhookRow({ webhook: w, projectId }: { webhook: WebhookEndpoint; projectId: string }) {
  const status = endpointStatus(w);
  return (
    <TableRow className="fine:hover:bg-muted/50">
      <TableCell className="h-[52px] sm:w-[44%] sm:max-w-0">
        <div className="flex min-w-0 flex-col gap-0.5">
          <Link
            to="/p/$projectId/integrations/webhooks/$webhookId"
            params={{ projectId, webhookId: w.id }}
            className="block truncate rounded-sm font-mono text-code text-foreground underline-offset-[3px] outline-hidden hover:underline focus-visible:ring-2 focus-visible:ring-ring"
            title={w.url}
            dir="ltr"
          >
            {middleTruncate(w.url)}
          </Link>
          {w.description ? (
            <span
              className="name block text-meta text-muted-foreground"
              dir="auto"
              title={w.description}
            >
              {w.description}
            </span>
          ) : null}
        </div>
      </TableCell>
      <TableCell data-label="Events" className="sm:max-w-0">
        <span className="flex flex-wrap gap-1">
          {w.events.map((e) => (
            <Badge key={e} variant="neutral" className="font-mono text-[11px] font-normal">
              {e}
            </Badge>
          ))}
        </span>
      </TableCell>
      <TableCell data-label="Status" className="whitespace-nowrap">
        <Badge variant={status.tone}>{status.label}</Badge>
      </TableCell>
      <TableCell
        data-label="Last success"
        className="whitespace-nowrap text-muted-foreground sm:text-right"
      >
        {w.lastSuccessAt ? <Time iso={w.lastSuccessAt} /> : "Never"}
      </TableCell>
    </TableRow>
  );
}
