import { useParams } from "@tanstack/react-router";
import { lazy, Suspense, useEffect } from "react";
import { PageBody, PageFrame, PageHeader } from "#components/page-header";
import { RowsSkeleton } from "#components/settings-rows";
import { NoAccess, NotFound } from "#components/states";
import { useInstance, useSignedInMe } from "../api/queries/me";
import { setTitle } from "../lib/title";
import { ORG_SETTINGS, type OrgSettingsSection, useCurrentOrg } from "../shell/current";
import { AgentsSection } from "./AgentsSection";
import { ApiKeysSection } from "./ApiKeys";
import { AuditSection } from "./Audit";
import { BrandingSection } from "./Branding";
import { GeneralSection } from "./General";
import { MembersSection } from "./Members";

// Organization settings: one route per section under `/o/:orgId/settings`, titled in the panel;
// the sections are listed by the settings sidebar ("Organization settings"), which names the
// organization. Each section is gated by its own capability; a section the person may not open
// shows NoAccess, and the sidebar lists only those they may.

const Billing = lazy(() => import("./Billing"));
const SECTIONS = ORG_SETTINGS;

type Section = OrgSettingsSection;

/** The line under each section's title. */
const LINES: Record<Section, string> = {
  "": "The organization’s name, who owns it, and deleting it.",
  members: "Who runs this organization, and the invites waiting to be used.",
  "api-keys": "Keys for scripts and AI agents that use the REST API.",
  agents: "Connect coding agents to read and resolve feedback.",
  branding: "How invitation and notification emails look.",
  billing: "Your plan, usage and payment details.",
  audit: "Who changed what in this organization.",
};

export function OrgSettingsScreen() {
  const { section = "" } = useParams({ strict: false }) as { section?: string };
  const billing = useInstance().data?.billing;
  const me = useSignedInMe();
  const current = useCurrentOrg();
  const entry = SECTIONS[section as Section];

  useEffect(() => {
    if (entry && current?.name) setTitle(`${entry.title} · ${current.name}`);
  }, [entry, current?.name]);

  if (!entry || (section === "billing" && (!billing || !current?.member))) return <NotFound />;
  // The instance admin's capabilities arrive with GET /organizations/:id.
  if (current && !current.member && me.isInstanceAdmin && current.can === null) {
    // The title and its line, then a card of rows at their loaded height (32 px fields).
    return (
      <PageFrame>
        <PageHeader title={entry.title} description={LINES[section as Section]} />
        <PageBody
          width={
            section === "" || section === "branding" || section === "agents" ? "form" : "table"
          }
        >
          <RowsSkeleton rows={2} />
        </PageBody>
      </PageFrame>
    );
  }
  if (!current?.can?.[entry.cap]) return <NoAccess who={current?.name} />;
  return (
    <PageFrame>
      <PageHeader title={entry.title} description={LINES[section as Section]} />
      <PageBody
        width={
          section !== "" && section !== "branding" && section !== "agents" && section !== "billing"
            ? "table"
            : "form"
        }
      >
        {section === "" ? <GeneralSection org={current} /> : null}
        {section === "members" ? <MembersSection org={current} /> : null}
        {section === "api-keys" ? <ApiKeysSection org={current} /> : null}
        {section === "agents" ? <AgentsSection org={current} /> : null}
        {section === "branding" ? <BrandingSection org={current} /> : null}
        {section === "billing" ? (
          <Suspense fallback={<RowsSkeleton rows={3} />}>
            <Billing key={current.id} orgId={current.id} />
          </Suspense>
        ) : null}
        {section === "audit" ? <AuditSection org={current} /> : null}
      </PageBody>
    </PageFrame>
  );
}
