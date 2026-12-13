import type { EmailPreviewList } from "@overmark/shared/notifications";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useParams, useSearch } from "@tanstack/react-router";
import { ChevronLeft } from "lucide-react";
import { useEffect, useMemo } from "react";
import { RadioField, SelectField } from "#components/fields";
import { PageBody, PageFrame, PageHeader } from "#components/page-header";
import { ErrorBlock, NoAccess, Skeleton } from "#components/states";
import { Button } from "#components/ui/button";
import { Card, CardContent } from "#components/ui/card";
import { Tabs, TabsList, TabsTrigger } from "#components/ui/tabs";
import { projectsQuery, useSignedInMe } from "../api/queries/me";
import { emailPreviewsQuery } from "../api/queries/settings";
import { type EmailPreviewSearch, parseEmailPreviewSearch } from "../lib/search";
import { setTitle } from "../lib/title";
import { useCurrentOrg } from "../shell/current";

// `/o/:orgId/settings/branding/preview` (notifications design §7): every email the instance
// sends, with sample content and the organization's or a project's branding. The document comes
// from the server and is shown in an `<iframe sandbox="">`: no scripts, an opaque origin, inert
// links. Template, branding and format live in the URL, so a preview can be shared and reloaded.

type Template = EmailPreviewList["templates"][number];

export function EmailPreviewScreen() {
  const { orgId } = useParams({ strict: false }) as { orgId: string };
  const current = useCurrentOrg();
  const me = useSignedInMe();
  const raw = useSearch({ strict: false }) as Record<string, unknown>;
  const search = useMemo(() => parseEmailPreviewSearch(raw), [raw]);
  const navigate = useNavigate();
  const allowed = Boolean(current?.can?.branding);
  const projects = useQuery({ ...projectsQuery(me.user.id, orgId), enabled: allowed });
  const projectId =
    search.project && projects.data?.some((p) => p.id === search.project) ? search.project : null;
  const list = useQuery({
    ...emailPreviewsQuery(me.user.id, orgId, projectId),
    enabled: allowed && (search.project === undefined || projects.isSuccess),
    placeholderData: (prev) => prev,
  });

  useEffect(() => {
    if (current?.name) setTitle(`Email preview · ${current.name}`);
  }, [current?.name]);

  const go = (patch: Partial<EmailPreviewSearch>) =>
    void navigate({
      to: "/o/$orgId/settings/branding/preview",
      params: { orgId },
      search: { ...search, ...patch },
      replace: true,
    });

  if (current && current.can === null && !current.member && me.isInstanceAdmin) {
    return (
      <PageFrame>
        <Head orgId={orgId} />
        <PageBody width="table">
          <PreviewSkeleton />
        </PageBody>
      </PageFrame>
    );
  }
  if (!allowed) return <NoAccess who={current?.name} />;

  const templates = list.data?.templates ?? [];
  const chosen: Template | undefined =
    templates.find((t) => t.id === search.template) ?? templates[0];
  const format = search.format === "text" ? "txt" : "html";
  const src = chosen
    ? `/api/v1/organizations/${orgId}/email-previews/${chosen.id}.${format}${projectId ? `?projectId=${projectId}` : ""}`
    : null;

  return (
    <PageFrame>
      <Head orgId={orgId} />
      <PageBody width="table" className="gap-6">
        {list.isError ? (
          <ErrorBlock
            onRetry={() => void list.refetch()}
            error={list.error}
            retrying={list.isFetching}
          />
        ) : (
          <div className="grid gap-4 lg:grid-cols-[minmax(240px,280px)_minmax(0,1fr)]">
            <Card className="h-fit min-w-0">
              <CardContent className="flex flex-col gap-4 py-4">
                <SelectField
                  label="Branding"
                  value={projectId ?? ""}
                  onChange={(e) => go({ project: e.target.value || undefined })}
                  disabled={!projects.isSuccess}
                >
                  <option value="">Organization default</option>
                  {(projects.data ?? []).map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </SelectField>
                {list.isPending ? (
                  <TemplatesSkeleton />
                ) : (
                  <>
                    {/* Phones and tablets: one select; from 1024 px the list with subjects. */}
                    <SelectField
                      label="Email"
                      className="lg:hidden"
                      value={chosen?.id ?? ""}
                      onChange={(e) => go({ template: e.target.value })}
                    >
                      {templates.map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.label}
                        </option>
                      ))}
                    </SelectField>
                    <RadioField
                      legend="Email"
                      // Grid items default to min-width: auto; let the subjects truncate.
                      className="max-lg:hidden [&_[role=radiogroup]]:grid-cols-[minmax(0,1fr)]"
                      value={chosen?.id ?? null}
                      onValueChange={(template) => go({ template })}
                      options={templates.map((t) => ({
                        value: t.id,
                        label: t.label,
                        // One line, cut with an ellipsis (no line-clamp in this nested flex);
                        // the whole subject is in the header beside the preview.
                        description: (
                          <span className="block truncate" title={t.subject}>
                            {t.subject}
                          </span>
                        ),
                      }))}
                    />
                  </>
                )}
              </CardContent>
            </Card>
            <Card className="min-w-0 overflow-hidden">
              <div className="flex items-center justify-between gap-x-4 gap-y-3 border-b border-border px-4 py-3 max-sm:flex-col-reverse max-sm:items-stretch">
                <dl className="grid min-w-0 flex-1 grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5 text-body">
                  <dt className="text-muted-foreground">From</dt>
                  <dd className="name min-w-0" dir="auto">
                    {chosen ? chosen.fromName : <Skeleton className="my-0.5 h-4 w-32" />}
                  </dd>
                  <dt className="text-muted-foreground">Subject</dt>
                  <dd className="min-w-0 break-words" dir="auto">
                    {chosen ? chosen.subject : <Skeleton className="my-0.5 h-4 w-64 max-w-full" />}
                  </dd>
                </dl>
                <Tabs
                  value={format === "txt" ? "text" : "html"}
                  onValueChange={(v) => go({ format: v === "text" ? "text" : undefined })}
                  activationMode="automatic"
                >
                  <TabsList aria-label="Format">
                    <TabsTrigger value="html" id="preview-tab-html" aria-controls="preview-panel">
                      HTML
                    </TabsTrigger>
                    <TabsTrigger value="text" id="preview-tab-text" aria-controls="preview-panel">
                      Text
                    </TabsTrigger>
                  </TabsList>
                </Tabs>
              </div>
              {/* Light like the email; fixed height so switching templates moves nothing. */}
              <div
                id="preview-panel"
                role="tabpanel"
                aria-label={format === "txt" ? "Text" : "HTML"}
                className="h-[min(760px,75svh)] min-h-[480px] bg-white"
              >
                {src ? (
                  <iframe
                    key={src}
                    src={src}
                    sandbox=""
                    title="Email preview"
                    referrerPolicy="no-referrer"
                    className="block size-full border-0"
                  />
                ) : null}
              </div>
            </Card>
          </div>
        )}
      </PageBody>
    </PageFrame>
  );
}

function Head({ orgId }: { orgId: string }) {
  return (
    <div className="flex flex-col gap-2">
      <Button
        variant="link"
        className="w-fit text-meta before:-inset-y-3 coarse:before:-inset-y-3.5"
        asChild
      >
        <Link to="/o/$orgId/settings/$section" params={{ orgId, section: "branding" }}>
          <ChevronLeft strokeWidth={1.5} aria-hidden="true" />
          Branding
        </Link>
      </Button>
      <PageHeader
        title="Email preview"
        description="Sample content with your branding. Sign-in and password emails always use Overmark’s."
      />
    </div>
  );
}

/**
 * The template list while it loads (Part A left 40 px blocks here): the legend and radio rows of
 * the loaded list's height, a 16 px dot, a 20 px label line and a 16 px subject line each.
 */
function TemplatesSkeleton() {
  return (
    <div className="flex flex-col" aria-busy="true">
      <span className="sr-only">Loading</span>
      <Skeleton className="mb-2 h-[18px] w-12 max-lg:hidden" />
      {[0, 1, 2, 3, 4, 5].map((i) => (
        <div key={i} className="flex gap-2.5 py-[11px] max-lg:hidden coarse:py-[13px]">
          <Skeleton className="mt-0.5 size-4 flex-none rounded-full" />
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <Skeleton className="my-0.5 h-4 w-24" />
            <Skeleton className="h-4 w-full" />
          </div>
        </div>
      ))}
      <div className="flex flex-col gap-1.5 lg:hidden">
        <Skeleton className="h-[18px] w-12" />
        <Skeleton className="h-8 w-full coarse:h-11" />
      </div>
    </div>
  );
}

/** The whole screen's body while the organization's capabilities arrive. */
function PreviewSkeleton() {
  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(240px,280px)_minmax(0,1fr)]">
      <Card className="h-fit">
        <CardContent className="flex flex-col gap-4 py-4">
          <div className="flex flex-col gap-1.5">
            <Skeleton className="h-[18px] w-16" />
            <Skeleton className="h-8 w-full coarse:h-11" />
          </div>
          <TemplatesSkeleton />
        </CardContent>
      </Card>
      <Skeleton className="h-[min(760px,75svh)] min-h-[480px] rounded-lg" />
    </div>
  );
}
