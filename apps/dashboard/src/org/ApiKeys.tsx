import { MCP_PATH } from "@overmark/shared/mcp";
import type { ApiKeySummary } from "@overmark/shared/types";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Info, KeyRound, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "#components/button";
import { CheckboxField } from "#components/checkbox-field";
import { ConfirmDialog } from "#components/confirm-dialog";
import { CopyField } from "#components/copy-field";
import { Disclosure } from "#components/disclosure";
import { FieldMessage } from "#components/field-message";
import { RadioField, SelectField } from "#components/fields";
import { FormDialog } from "#components/form-dialog";
import { Note } from "#components/note";
import { SettingsSection } from "#components/page-header";
import { ResponsiveTable } from "#components/responsive-table";
import { RowMenu } from "#components/row-menu";
import { ErrorBlock } from "#components/states";
import { TableSkeleton } from "#components/table-skeleton";
import { TextField } from "#components/text-field";
import { Time } from "#components/time";
import { useToast } from "#components/toast";
import { Badge } from "#components/ui/badge";
import { DropdownMenuItem, DropdownMenuSeparator } from "#components/ui/dropdown-menu";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia } from "#components/ui/empty";
import { FieldLegend, FieldSet } from "#components/ui/field";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "#components/ui/table";
import { api } from "../api/client";
import { keys } from "../api/keys";
import { messageFor } from "../api/messages";
import { projectsQuery, useSignedInMe } from "../api/queries/me";
import { apiKeysQuery, orgMembersQuery } from "../api/queries/settings";
import { refreshAccessOn } from "../lib/access";
import { apiKeySchema } from "../lib/schemas";
import { shortDate } from "../lib/time";
import { useWriteProps } from "../shell/billing-access";
import type { CurrentOrg } from "../shell/current";
import { AgentSnippets } from "./AgentSnippets";

// API keys (dashboard design §5.3; restyle design subtraction list), `can.apiKeys`: no key stub
// and no "Created by" column (the creator is in the row's Details). The key itself comes back
// once, from the create call; it lives in the open dialog's content only and is dropped when the
// dialog closes. It never reaches the query cache, the URL, storage or the console.

export function ApiKeysSection({ org }: { org: CurrentOrg }) {
  const writeProps = useWriteProps();
  const me = useSignedInMe();
  const queryClient = useQueryClient();
  const toast = useToast();
  const query = useQuery(apiKeysQuery(me.user.id, org.id));
  const members = useQuery(orgMembersQuery(me.user.id, org.id));
  const projects = useQuery(projectsQuery(me.user.id, org.id));
  const [creating, setCreating] = useState(false);
  const [deleting, setDeleting] = useState<ApiKeySummary | null>(null);
  const [details, setDetails] = useState<ApiKeySummary | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const nameOf = (userId: string | null) => {
    if (!userId) return "Nobody (created by the system)";
    if (!members.data) return "";
    return members.data.find((m) => m.userId === userId)?.name ?? "Former member";
  };
  const projectNames = (ids: string[] | null) => {
    if (ids === null) return "All projects";
    return ids
      .map((id) => projects.data?.find((p) => p.id === id)?.name ?? "Deleted project")
      .join(", ");
  };

  const remove = async () => {
    if (!deleting || pending) return;
    setPending(true);
    setError(null);
    try {
      await api("DELETE", `/organizations/${org.id}/api-keys/${deleting.id}`);
      queryClient.setQueryData<ApiKeySummary[]>(keys.apiKeys(me.user.id, org.id), (prev) =>
        prev?.filter((k) => k.id !== deleting.id),
      );
      setDeleting(null);
      toast("API key deleted");
    } catch (e) {
      refreshAccessOn(queryClient, e);
      setError(messageFor(e));
    } finally {
      setPending(false);
    }
  };

  const rows = query.data ?? [];
  return (
    <>
      {/* No section title: the page's h1 and line already say "API keys" (review S3). */}
      <SettingsSection
        description="A key acts as this organization. Comments it writes appear under the key’s name."
        aside={
          <Button {...writeProps} onClick={() => setCreating(true)}>
            Create key
          </Button>
        }
      >
        {query.isPending ? (
          <TableSkeleton rows={2} columns={5} phoneRow={113} />
        ) : query.isError ? (
          <ErrorBlock
            onRetry={() => void query.refetch()}
            error={query.error}
            retrying={query.isFetching}
            inline
          />
        ) : rows.length === 0 ? (
          <Empty framed className="py-10">
            <EmptyMedia>
              <KeyRound strokeWidth={1.5} />
            </EmptyMedia>
            <EmptyHeader>
              <EmptyDescription>
                No API keys. Create one to let a script or an AI agent read and resolve comments.
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <ResponsiveTable>
            <TableHeader>
              <TableRow>
                <TableHead scope="col">Name</TableHead>
                <TableHead scope="col">Projects</TableHead>
                <TableHead scope="col">Access</TableHead>
                <TableHead scope="col">Last used</TableHead>
                <TableHead scope="col">Expires</TableHead>
                <TableHead scope="col">
                  <span className="sr-only">Actions</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((k) => (
                <TableRow key={k.id}>
                  <TableCell className="sm:w-[24%] sm:max-w-0">
                    <span className="flex min-w-0 items-center gap-2.5">
                      <span
                        aria-hidden="true"
                        className="flex size-6 flex-none items-center justify-center rounded-sm bg-muted text-faint"
                      >
                        <KeyRound size={16} strokeWidth={1.5} />
                      </span>
                      <span className="name min-w-0 text-control" dir="auto" title={k.name}>
                        {k.name}
                      </span>
                    </span>
                  </TableCell>
                  <TableCell data-label="Projects" className="sm:max-w-0">
                    <span className="name block" dir="auto" title={projectNames(k.projectIds)}>
                      {projectNames(k.projectIds)}
                    </span>
                  </TableCell>
                  <TableCell data-label="Access" className="whitespace-nowrap">
                    <Badge variant={k.readOnly ? "neutral" : "outline"}>
                      {k.readOnly ? "Read only" : "Read and write"}
                    </Badge>
                  </TableCell>
                  <TableCell
                    data-label="Last used"
                    className="whitespace-nowrap text-muted-foreground"
                  >
                    {k.lastUsedAt ? <Time iso={k.lastUsedAt} /> : "Never"}
                  </TableCell>
                  <TableCell
                    data-label="Expires"
                    className="whitespace-nowrap text-muted-foreground tabular-nums"
                  >
                    {k.expiresAt ? shortDate(k.expiresAt) : "Never"}
                  </TableCell>
                  <TableCell data-action="" className="w-px text-right">
                    <RowMenu label={`Actions for ${k.name}`}>
                      <DropdownMenuItem onSelect={() => setDetails(k)}>
                        <Info strokeWidth={1.5} aria-hidden="true" />
                        Details
                      </DropdownMenuItem>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem variant="destructive" onSelect={() => setDeleting(k)}>
                        <Trash2 strokeWidth={1.5} aria-hidden="true" />
                        Delete
                      </DropdownMenuItem>
                    </RowMenu>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </ResponsiveTable>
        )}
      </SettingsSection>
      <CreateKeyDialog
        open={creating}
        onClose={() => setCreating(false)}
        org={org}
        projects={(projects.data ?? []).map((p) => ({ id: p.id, name: p.name }))}
      />
      <FormDialog
        open={details !== null}
        onClose={() => setDetails(null)}
        title={details?.name ?? "API key"}
        size="confirm"
        actions={
          <Button variant="secondary" data-autofocus onClick={() => setDetails(null)}>
            Close
          </Button>
        }
      >
        {details ? (
          <dl className="m-0 grid grid-cols-[max-content_minmax(0,1fr)] gap-x-4 gap-y-2">
            <dt className="text-meta text-muted-foreground">Key</dt>
            <dd className="m-0 font-mono text-code">{details.start ? `${details.start}…` : ""}</dd>
            <dt className="text-meta text-muted-foreground">Created by</dt>
            <dd className="m-0 [overflow-wrap:anywhere]" dir="auto">
              {nameOf(details.createdBy)}
            </dd>
            <dt className="text-meta text-muted-foreground">Projects</dt>
            <dd className="m-0 [overflow-wrap:anywhere]" dir="auto">
              {projectNames(details.projectIds)}
            </dd>
            <dt className="text-meta text-muted-foreground">Access</dt>
            <dd className="m-0">{details.readOnly ? "Read only" : "Read and write"}</dd>
          </dl>
        ) : null}
      </FormDialog>
      <ConfirmDialog
        open={deleting !== null}
        onClose={() => {
          setDeleting(null);
          setError(null);
        }}
        title={`Delete ${deleting?.name ?? "this key"}?`}
        confirmLabel="Delete key"
        onConfirm={remove}
        pending={pending}
        error={error}
      >
        <p>
          Scripts using <strong dir="auto">{deleting?.name}</strong> stop working at once. Comments
          it wrote stay.
        </p>
      </ConfirmDialog>
    </>
  );
}

const EXPIRY = [
  { value: "never", label: "Never" },
  { value: "30", label: "In 30 days" },
  { value: "90", label: "In 90 days" },
  { value: "365", label: "In 365 days" },
];

/**
 * Create a key. From "Agents (MCP)" (`forAgent`) the name starts as "Claude Code" and the result
 * opens on the agent snippets (MCP and webhooks design §4.1); from API keys they sit closed
 * under "Connect an agent".
 */
export function CreateKeyDialog({
  open,
  onClose,
  org,
  projects,
  forAgent = false,
}: {
  open: boolean;
  onClose: () => void;
  org: CurrentOrg;
  projects: { id: string; name: string }[];
  forAgent?: boolean;
}) {
  const me = useSignedInMe();
  const queryClient = useQueryClient();
  const [name, setName] = useState("");
  const [scope, setScope] = useState<"all" | "some">("all");
  const [chosen, setChosen] = useState<string[]>([]);
  const [readOnly, setReadOnly] = useState(false);
  const [expiry, setExpiry] = useState("never");
  const [errors, setErrors] = useState<{ name?: string; projectIds?: string; form?: string }>({});
  const [pending, setPending] = useState(false);
  // The clear key: dialog state only, cleared on close.
  const [secret, setSecret] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setName(forAgent ? "Claude Code" : "");
      setScope("all");
      setChosen([]);
      setReadOnly(false);
      setExpiry("never");
      setErrors({});
      setSecret(null);
    }
  }, [open, forAgent]);

  const close = () => {
    setSecret(null);
    onClose();
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (pending) return;
    const body = {
      name: name.trim(),
      projectIds: scope === "all" ? null : chosen,
      readOnly,
      expiresInDays: expiry === "never" ? null : Number(expiry),
    };
    const parsed = apiKeySchema.safeParse(body);
    if (!parsed.success) {
      const next: typeof errors = {};
      for (const i of parsed.error.issues) {
        const key = String(i.path[0]);
        if (key === "name" || key === "projectIds") next[key] ??= i.message;
        else next.form ??= i.message;
      }
      setErrors(next);
      return;
    }
    setErrors({});
    setPending(true);
    try {
      const res = await api<{ apiKey: ApiKeySummary; key: string }>(
        "POST",
        `/organizations/${org.id}/api-keys`,
        { body: parsed.data },
      );
      // Only the summary goes into the cache; the key stays here.
      const { apiKey } = res;
      queryClient.setQueryData<ApiKeySummary[]>(keys.apiKeys(me.user.id, org.id), (prev) =>
        prev ? [apiKey, ...prev] : prev,
      );
      void queryClient.invalidateQueries({ queryKey: keys.apiKeys(me.user.id, org.id) });
      setSecret(res.key);
    } catch (e) {
      refreshAccessOn(queryClient, e);
      setErrors({ form: messageFor(e) });
    } finally {
      setPending(false);
    }
  };

  if (secret) {
    return (
      <FormDialog
        open={open}
        onClose={close}
        title="API key created"
        shownOnce
        className="sm:max-w-[640px]"
        actions={
          <Button data-autofocus onClick={close}>
            Done
          </Button>
        }
      >
        <CreatedKey name={name.trim()} secret={secret} />
        <Disclosure
          label="Connect an agent"
          defaultOpen={forAgent}
          className="mt-4"
          contentClassName="pt-3"
        >
          <AgentSnippets
            url={`${location.origin}${MCP_PATH}`}
            apiKey={secret}
            readOnly={readOnly}
          />
        </Disclosure>
      </FormDialog>
    );
  }

  return (
    <FormDialog
      open={open}
      onClose={close}
      title="Create API key"
      actions={
        <>
          <Button variant="secondary" onClick={close}>
            Cancel
          </Button>
          <Button type="submit" form="api-key-form" pending={pending} pendingLabel="Creating…">
            Create key
          </Button>
        </>
      }
    >
      <form id="api-key-form" onSubmit={submit} noValidate className="flex flex-col gap-5">
        <TextField
          label="Name"
          description="Shown as the author of what the key writes, e.g. “CI agent”."
          value={name}
          onChange={(e) => setName(e.target.value)}
          error={errors.name}
          maxLength={32}
          autoComplete="off"
        />
        <div className="flex flex-col gap-0">
          <RadioField
            legend="Projects"
            value={scope}
            onValueChange={setScope}
            options={[
              {
                value: "all",
                label: "All projects",
                description: "Including projects created later.",
              },
              { value: "some", label: "Only these", disabled: projects.length === 0 },
            ]}
          />
          {scope === "some" ? (
            <FieldSet
              className="relative ml-6 max-h-48 gap-0 overflow-y-auto"
              aria-describedby={errors.projectIds ? "key-projects-error" : undefined}
            >
              <FieldLegend className="sr-only">Projects the key can use</FieldLegend>
              {projects.map((p) => (
                <CheckboxField
                  key={p.id}
                  label={p.name}
                  checked={chosen.includes(p.id)}
                  onCheckedChange={(c) =>
                    setChosen((prev) =>
                      c === true ? [...prev, p.id] : prev.filter((x) => x !== p.id),
                    )
                  }
                />
              ))}
              {errors.projectIds ? (
                <FieldMessage id="key-projects-error">{errors.projectIds}</FieldMessage>
              ) : null}
            </FieldSet>
          ) : null}
        </div>
        <CheckboxField
          label="Read only"
          className="-mt-3"
          description="The key can read comments but not write, resolve or delete."
          checked={readOnly}
          onCheckedChange={(c) => setReadOnly(c === true)}
        />
        <SelectField label="Expires" value={expiry} onChange={(e) => setExpiry(e.target.value)}>
          {EXPIRY.map((x) => (
            <option key={x.value} value={x.value}>
              {x.label}
            </option>
          ))}
        </SelectField>
        {errors.form ? (
          <Note tone="error" role="alert">
            {errors.form}
          </Note>
        ) : null}
      </form>
    </FormDialog>
  );
}

/** The new key, shown once (inside the dialog's content, so it unmounts with it). */
function CreatedKey({ name, secret }: { name: string; secret: string }) {
  return (
    <div className="flex flex-col gap-4">
      <CopyField label={name} value={secret} copyLabel="Copy API key" />
      <Note tone="warn">
        Copy the key now. It won’t be shown again; if you lose it, delete it and create a new one.
      </Note>
      {/* No docs site to link to yet (deviation B): one line says how to use it. */}
      <p className="text-meta text-muted-foreground">
        Send it as a Bearer token to{" "}
        <span className="font-mono text-code [overflow-wrap:anywhere]">
          {location.origin}/api/v1
        </span>
        .
      </p>
    </div>
  );
}
