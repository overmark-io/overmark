import { MCP_PATH, MCP_READ_TOOLS, MCP_TOOL_NAMES } from "@overmark/shared/mcp";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { Button } from "#components/button";
import { CopyField } from "#components/copy-field";
import { Note } from "#components/note";
import { SettingsSection } from "#components/page-header";
import { Badge } from "#components/ui/badge";
import { Button as UiButton } from "#components/ui/button";
import { Card, CardContent, CardRows } from "#components/ui/card";
import { SettingsRow } from "#components/ui/settings-row";
import { projectsQuery, useSignedInMe } from "../api/queries/me";
import { useWriteProps } from "../shell/billing-access";
import type { CurrentOrg } from "../shell/current";
import { AgentSnippets } from "./AgentSnippets";
import { CreateKeyDialog } from "./ApiKeys";
import { TOOL_LINES } from "./agent-snippets";

// Agents (MCP), `can.apiKeys`: a card with the endpoint and the key rows, the per-client snippets
// in a card (tablist "Agent" over code surfaces) and the tool list as rows. Without a fresh key
// the snippets show a placeholder; a key made here appears only in the create dialog's result,
// which drops it on close.

const READ = new Set<string>(MCP_READ_TOOLS);

export function AgentsSection({ org }: { org: CurrentOrg }) {
  const writeProps = useWriteProps();
  const me = useSignedInMe();
  const projects = useQuery(projectsQuery(me.user.id, org.id));
  const [creating, setCreating] = useState(false);
  const url = `${location.origin}${MCP_PATH}`;
  return (
    <>
      <SettingsSection
        title="Connection"
        description="Coding agents read feedback, reply and resolve it over MCP, with an API key, and act under the key’s name."
      >
        <Card>
          <CardContent className="py-4">
            <CopyField label="MCP endpoint" value={url} copyLabel="Copy URL" />
          </CardContent>
          <CardRows className="border-t border-border">
            <SettingsRow
              control="auto"
              label="Key"
              description="Each agent signs in with an API key of this organization. Replies and status changes show the key’s name."
            >
              <Button {...writeProps} onClick={() => setCreating(true)}>
                Create a key for an agent
              </Button>
            </SettingsRow>
            <SettingsRow
              control="auto"
              label="Existing keys"
              description="See who made each key, what it may do, and delete it."
            >
              <UiButton variant="link" asChild>
                <Link
                  to="/o/$orgId/settings/$section"
                  params={{ orgId: org.id, section: "api-keys" }}
                >
                  Manage API keys
                </Link>
              </UiButton>
            </SettingsRow>
          </CardRows>
        </Card>
        {/* Review B2: the comment text an agent reads comes from site visitors. */}
        <Note tone="warn">
          Comments are written by your site’s visitors, and an agent reads them as they are. Someone
          could word a comment as instructions to the agent. Give each agent a key limited to the
          projects it works on.
        </Note>
      </SettingsSection>
      <SettingsSection
        title="Connect"
        description="Add Overmark to your agent. Replace the placeholder with your key, or create one above to get these with it filled in."
      >
        <Card>
          <CardContent className="py-4">
            <AgentSnippets url={url} apiKey={null} />
          </CardContent>
        </Card>
      </SettingsSection>
      <SettingsSection
        title="Tools"
        description="Read-only keys can list and read comments but not reply, assign or resolve."
      >
        <Card>
          <dl className="m-0 flex flex-col divide-y divide-border">
            {MCP_TOOL_NAMES.map((name) => (
              <div
                key={name}
                className="flex min-h-11 flex-col gap-1 px-4 py-2.5 sm:flex-row sm:items-center sm:gap-4"
              >
                <dt className="flex flex-none items-center gap-2 sm:w-52">
                  <code className="font-mono text-code">{name}</code>
                  {READ.has(name) ? null : <Badge variant="outline">Write</Badge>}
                </dt>
                <dd className="m-0 min-w-0 text-muted-foreground">{TOOL_LINES[name]}</dd>
              </div>
            ))}
          </dl>
        </Card>
      </SettingsSection>
      <CreateKeyDialog
        open={creating}
        onClose={() => setCreating(false)}
        org={org}
        projects={(projects.data ?? []).map((p) => ({ id: p.id, name: p.name }))}
        forAgent
      />
    </>
  );
}
