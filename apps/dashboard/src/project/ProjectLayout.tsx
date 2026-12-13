import { useQuery } from "@tanstack/react-query";
import { Outlet, useMatchRoute, useParams } from "@tanstack/react-router";
import { useEffect } from "react";
import { NavTabs, PageBody, PageFrame } from "#components/page-header";
import { RowsSkeleton } from "#components/settings-rows";
import { ErrorBlock, NotFound, Skeleton } from "#components/states";
import { isFailure } from "../api/client";
import { projectQuery, useSignedInMe } from "../api/queries/me";
import { setTitle } from "../lib/title";
import { useCurrentOrg } from "../shell/current";
import { PanelBar } from "../shell/PanelBar";
import { ProjectContext } from "./project-context";

// The project's panel bar: the project's name and its pill tabs, Comments always, Install and
// Settings with `can.settings`, People with `can.share`, Integrations with `can.webhooks`.
// No organization eyebrow: the sidebar names it. The tabs are
// navigation (`NavTabs`), and each tab's own heading is visually hidden under them.

export function ProjectLayout() {
  const me = useSignedInMe();
  const { projectId } = useParams({ from: "/app/p/$projectId" });
  const query = useQuery(projectQuery(me.user.id, projectId));
  const current = useCurrentOrg();
  const match = useMatchRoute();

  useEffect(() => {
    if (query.data) setTitle(query.data.project.name);
  }, [query.data]);

  if (query.isPending) {
    // Under the bar, rows in the shape of the tab that is opening, so the body isn't blank
    // (review N8): comment rows on Comments, a card of settings rows elsewhere.
    const onComments = Boolean(match({ to: "/p/$projectId/comments", fuzzy: true }));
    return (
      <div aria-busy="true">
        <span className="sr-only">Loading</span>
        <PanelBar
          title={<Skeleton className="h-4 w-28" />}
          tabs={
            <div className="flex items-center gap-2 px-1">
              <Skeleton className="h-4 w-20" />
              <Skeleton className="h-4 w-14" />
              <Skeleton className="h-4 w-14" />
            </div>
          }
        />
        {onComments ? (
          // CommentRow's skeleton shape, drawn here: importing it would split a shared chunk
          // into the inbox's first load.
          <div className="flex w-full flex-col gap-0.5 p-2 sm:max-w-[320px] min-[1440px]:max-w-[360px]">
            {["a", "b", "c", "d", "e", "f"].map((k) => (
              <div
                key={k}
                className="grid min-h-14 grid-cols-[16px_minmax(0,1fr)] content-center gap-x-3 gap-y-0.5 px-3 py-2.5"
              >
                <Skeleton className="mt-px size-4 rounded-full" />
                <Skeleton className="my-[3px] h-3 w-11/12" />
                <Skeleton className="col-start-2 my-0.5 h-3 w-40" />
              </div>
            ))}
          </div>
        ) : (
          <PageFrame>
            <PageBody>
              <RowsSkeleton rows={3} />
            </PageBody>
          </PageFrame>
        )}
      </div>
    );
  }
  if (query.isError) {
    if (isFailure(query.error) && (query.error.status === 404 || query.error.status === 403)) {
      return <NotFound />;
    }
    return (
      <ErrorBlock
        onRetry={() => void query.refetch()}
        error={query.error}
        retrying={query.isFetching}
      />
    );
  }
  const { project, can } = query.data;
  const organizationName =
    current?.id === project.organizationId
      ? current.name
      : (me.projects.find((p) => p.id === project.id)?.organizationName ?? null);
  const tabs = [
    { to: "/p/$projectId/comments", label: "Comments", show: true },
    { to: "/p/$projectId/install", label: "Install", show: can.settings },
    { to: "/p/$projectId/people", label: "People", show: can.share },
    { to: "/p/$projectId/settings", label: "Settings", show: can.settings },
    { to: "/p/$projectId/integrations", label: "Integrations", show: can.webhooks },
  ] as const;
  return (
    <ProjectContext.Provider value={{ data: { ...query.data, organizationName } }}>
      <PanelBar
        title={
          <span className="name block" title={project.name}>
            {project.name}
          </span>
        }
        tabs={
          <NavTabs
            label="Project"
            items={tabs
              .filter((t) => t.show)
              .map((t) => ({
                to: t.to,
                params: { projectId },
                label: t.label,
                current: Boolean(match({ to: t.to, params: { projectId }, fuzzy: true })),
              }))}
          />
        }
      />
      <Outlet />
    </ProjectContext.Provider>
  );
}
