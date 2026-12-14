import type { MeResponse, OrgCan } from "@overmark/shared/types";
import { useQuery } from "@tanstack/react-query";
import { useParams } from "@tanstack/react-router";
import { useEffect } from "react";
import { orgQuery, projectQuery, useSignedInMe } from "../api/queries/me";
import { readCurrentOrg, writeCurrentOrg } from "../lib/current-org";

// Which organization is current (dashboard design §3.3) and what the person may do there.
// Capabilities come from `me.organizations[].can` for members; only the instance admin outside
// their memberships asks `GET /organizations/:id`. A project-only person has no organization
// capabilities and never calls it.

export interface CurrentOrg {
  id: string;
  name: string | null;
  /** Null for a project-only person. */
  can: OrgCan | null;
  /** "instance": the instance admin, not a member (the warning bar). */
  via: "organization" | "instance" | null;
  member: boolean;
}

export const anyOrgSetting = (can: OrgCan | null) =>
  Boolean(can && (can.update || can.members || can.apiKeys || can.branding || can.audit));

/**
 * The organization settings sections in order, each with the capability that opens it (dashboard
 * design §5.3): the settings sidebar lists them, the screen routes by them. "" is General.
 */
export const ORG_SETTINGS = {
  "": { title: "General", cap: "update" },
  members: { title: "Members", cap: "members" },
  "api-keys": { title: "API keys", cap: "apiKeys" },
  agents: { title: "Agents (MCP)", cap: "apiKeys" },
  branding: { title: "Branding", cap: "branding" },
  billing: { title: "Billing", cap: "update" },
  audit: { title: "Audit log", cap: "audit" },
} as const satisfies Record<string, { title: string; cap: keyof OrgCan }>;

export type OrgSettingsSection = keyof typeof ORG_SETTINGS;

/** Settings mode: the sidebar lists settings on these paths. */
export const isSettingsPath = (pathname: string) =>
  /^\/(o\/[^/]+\/settings|account|admin)(\/|$)/.test(pathname);

/** The first organization settings screen the person may open (§5.2): "" is General. */
export function firstSettingsSection(can: OrgCan): string | null {
  if (can.update) return "";
  if (can.members) return "members";
  if (can.apiKeys) return "api-keys";
  if (can.branding) return "branding";
  if (can.audit) return "audit";
  return null;
}

/** The organization id the route names, directly or through its project. */
export function useRouteOrgId(me: MeResponse): string | null {
  const params = useParams({ strict: false }) as { orgId?: string; projectId?: string };
  const uid = me.user?.id ?? "";
  const project = useQuery({
    ...projectQuery(uid, params.projectId ?? ""),
    enabled: Boolean(uid && params.projectId),
  });
  if (params.orgId) return params.orgId;
  if (params.projectId) {
    return (
      project.data?.project.organizationId ??
      me.projects.find((p) => p.id === params.projectId)?.organizationId ??
      null
    );
  }
  return null;
}

export function useCurrentOrg(): CurrentOrg | null {
  const me = useSignedInMe();
  const routeOrg = useRouteOrgId(me);
  const stored = readCurrentOrg();
  const id =
    routeOrg ??
    (stored && me.organizations.some((o) => o.id === stored) ? stored : null) ??
    me.organizations[0]?.id ??
    null;
  const membership = id ? me.organizations.find((o) => o.id === id) : undefined;
  const asInstance = Boolean(id && !membership && me.isInstanceAdmin);
  const visited = useQuery({
    ...orgQuery(me.user.id, id ?? ""),
    enabled: Boolean(me.user.id) && asInstance,
  });

  useEffect(() => {
    if (id && membership) writeCurrentOrg(id);
  }, [id, membership]);

  if (!id) return null;
  if (membership) {
    return { id, name: membership.name, can: membership.can, via: "organization", member: true };
  }
  if (asInstance) {
    return {
      id,
      name: visited.data?.organization.name ?? null,
      can: visited.data?.can ?? null,
      via: visited.data?.via ?? null,
      member: false,
    };
  }
  const viaProject = me.projects.find((p) => p.organizationId === id);
  return { id, name: viaProject?.organizationName ?? null, can: null, via: null, member: false };
}
