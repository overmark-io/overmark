import { useQueries, useQuery } from "@tanstack/react-query";
import { Link, useParams } from "@tanstack/react-router";
import { FolderOpen } from "lucide-react";
import { Button } from "#components/button";
import { PageBody, PageFrame, PageHeader } from "#components/page-header";
import { Monogram } from "#components/person-avatar";
import { ResponsiveTable } from "#components/responsive-table";
import { ErrorBlock, NotFound } from "#components/states";
import { TableSkeleton } from "#components/table-skeleton";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "#components/ui/empty";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "#components/ui/table";
import { isFailure } from "../api/client";
import { countsQuery } from "../api/queries/comments";
import { projectsQuery, useSignedInMe } from "../api/queries/me";
import { useWriteProps } from "../shell/billing-access";
import { useCurrentOrg } from "../shell/current";
import { openCreateProjectFor } from "../shell/shell-context";

// Projects of an organization (dashboard design §5.3; restyle design subtraction list): Name ·
// Domains · Open comments (no "Created": nobody picks a project by its birthday), and "New
// project" with `can.createProject`. No eyebrow: the sidebar names the organization.

export function OrgProjectsScreen() {
  const writeProps = useWriteProps();
  const me = useSignedInMe();
  const { orgId } = useParams({ from: "/app/o/$orgId/projects" });
  const current = useCurrentOrg();
  const reachable =
    me.organizations.some((o) => o.id === orgId) ||
    me.isInstanceAdmin ||
    me.projects.some((p) => p.organizationId === orgId);
  const projects = useQuery({
    ...projectsQuery(
      me.user.id,
      reachable && (current?.member || me.isInstanceAdmin) ? orgId : "mine",
    ),
    enabled: Boolean(me.user.id) && reachable,
  });
  const rows = (projects.data ?? []).filter((p) => p.organizationId === orgId);
  // Counts only where the person reads the comments themselves (an instance admin visiting does
  // not, and gets no column).
  const readable = rows.some((p) => p.role !== null);
  const counts = useQueries({
    queries: rows.map((p) => ({ ...countsQuery(me.user.id, p.id), enabled: p.role !== null })),
  });
  if (!reachable) return <NotFound />;
  const canCreate = current?.id === orgId && current.can?.createProject;
  const newProject = canCreate ? (
    <Button {...writeProps} onClick={() => openCreateProjectFor(orgId)}>
      New project
    </Button>
  ) : null;
  return (
    <PageFrame>
      <PageHeader title="Projects" actions={rows.length > 0 ? newProject : null} />
      <PageBody width="table">
        {projects.isPending ? (
          <TableSkeleton rows={3} columns={3} twoLine phoneRow={89} />
        ) : projects.isError ? (
          isFailure(projects.error) && projects.error.status === 404 ? (
            <NotFound />
          ) : (
            <ErrorBlock
              onRetry={() => void projects.refetch()}
              error={projects.error}
              retrying={projects.isFetching}
            />
          )
        ) : rows.length === 0 ? (
          <Empty framed className="py-10">
            <EmptyMedia>
              <FolderOpen strokeWidth={1.5} />
            </EmptyMedia>
            <EmptyHeader>
              <EmptyTitle>
                {canCreate ? "No projects yet" : "No projects you can see yet"}
              </EmptyTitle>
              {canCreate ? (
                <EmptyDescription>
                  A project is one website you collect feedback on.
                </EmptyDescription>
              ) : null}
            </EmptyHeader>
            {newProject ? <EmptyContent>{newProject}</EmptyContent> : null}
          </Empty>
        ) : (
          <ResponsiveTable>
            <TableHeader>
              <TableRow>
                <TableHead scope="col">Name</TableHead>
                <TableHead scope="col">Domains</TableHead>
                {readable ? (
                  <TableHead scope="col" className="text-right">
                    Open comments
                  </TableHead>
                ) : null}
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((p, i) => {
                const open = counts[i]?.data?.open;
                return (
                  <TableRow key={p.id} className="fine:hover:bg-muted">
                    <TableCell className="h-[52px] sm:w-1/2 sm:max-w-0">
                      <span className="flex min-w-0 items-center gap-2.5">
                        <Monogram name={p.name} seed={p.id} className="size-6 text-[12px]" />
                        <Link
                          to="/p/$projectId"
                          params={{ projectId: p.id }}
                          className="name relative block min-w-0 rounded-sm text-control text-foreground outline-hidden before:absolute before:-inset-y-3 coarse:before:-inset-y-[13px] before:inset-x-0 before:content-[''] hover:underline focus-visible:ring-2 focus-visible:ring-ring"
                          dir="auto"
                          title={p.name}
                        >
                          {p.name}
                        </Link>
                      </span>
                    </TableCell>
                    <TableCell
                      data-label={p.allowedDomains.length ? "Domains" : undefined}
                      className="font-mono text-code text-muted-foreground"
                    >
                      {p.allowedDomains[0] ?? ""}
                      {p.allowedDomains.length > 1 ? ` +${p.allowedDomains.length - 1}` : ""}
                    </TableCell>
                    {readable ? (
                      <TableCell data-label="Open comments" className="tabular-nums sm:text-right">
                        {open === undefined ? "" : open.toLocaleString()}
                      </TableCell>
                    ) : null}
                  </TableRow>
                );
              })}
            </TableBody>
          </ResponsiveTable>
        )}
      </PageBody>
    </PageFrame>
  );
}
