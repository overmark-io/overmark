import type { WebhookEndpoint, WebhookEvent } from "@overmark/shared/types";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useParams } from "@tanstack/react-router";
import { ChevronLeft } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { Button } from "#components/button";
import { ConfirmDialog } from "#components/confirm-dialog";
import { SelectField } from "#components/fields";
import { FormDialog } from "#components/form-dialog";
import { Note } from "#components/note";
import { PageBody, PageFrame, PageHeader, SettingsSection } from "#components/page-header";
import {
  DangerRow,
  DangerZone,
  DirtyFooter,
  FieldRow,
  RowsSkeleton,
  SwitchRow,
} from "#components/settings-rows";
import { ErrorBlock, NoAccess, NotFound, Skeleton } from "#components/states";
import { Time } from "#components/time";
import { useToast } from "#components/toast";
import { Badge } from "#components/ui/badge";
import { Card, CardContent, CardRows } from "#components/ui/card";
import { Input } from "#components/ui/input";
import { KeyValue, KeyValueItem } from "#components/ui/key-value";
import { SettingsRow } from "#components/ui/settings-row";
import { isFailure } from "../api/client";
import { messageFor } from "../api/messages";
import { useSignedInMe } from "../api/queries/me";
import { webhookQuery } from "../api/queries/webhooks";
import { useForm } from "../lib/form";
import { WEBHOOK_EVENTS, webhookEditSchema } from "../lib/schemas";
import { setTitle } from "../lib/title";
import { useWriteProps } from "../shell/billing-access";
import { useProject } from "./project-context";
import { Deliveries } from "./webhooks/Deliveries";
import { EventsField } from "./webhooks/EventsField";
import {
  endpointStatus,
  GRACE_OPTIONS,
  hostOf,
  middleTruncate,
  testResult,
} from "./webhooks/format";
import { SecretValue } from "./webhooks/SecretValue";
import { useWebhookActions } from "./webhooks/use-webhooks";

// One webhook endpoint, `can.webhooks`: a key–value overview with the on/off switch, then cards
// for address and description, events, on/off, the signing secret (reveal after a confirm, rotate
// with a grace period), test send, recent deliveries and delete (type the host). Each section
// saves on its own. A revealed or rotated secret is state of this screen only and is gone when
// you leave it.

export function WebhookDetail() {
  const { data } = useProject();
  if (!data.can.webhooks) return <NoAccess who={data.organizationName} />;
  return <Detail projectId={data.project.id} projectName={data.project.name} />;
}

function Detail({ projectId, projectName }: { projectId: string; projectName: string }) {
  const me = useSignedInMe();
  const { webhookId } = useParams({ from: "/app/p/$projectId/integrations/webhooks/$webhookId" });
  const query = useQuery(webhookQuery(me.user.id, projectId, webhookId));

  useEffect(() => {
    if (query.data) setTitle(`Webhook ${hostOf(query.data.url)} · ${projectName}`);
  }, [query.data, projectName]);

  if (query.isPending) {
    // The loaded screen's shape: the back link, the 28 px title, the overview card and a card of
    // 32 px field rows.
    return (
      <PageFrame>
        <div className="flex flex-col gap-3" aria-busy="true">
          <span className="sr-only">Loading</span>
          <BackLink projectId={projectId} />
          <Skeleton className="my-1 h-5 w-96 max-w-full" />
        </div>
        <PageBody>
          <Card aria-busy="true">
            <CardContent className="py-4">
              <KeyValue stack>
                {["Status", "Events", "Last delivered", "Created"].map((k) => (
                  <KeyValueItem key={k} label={k}>
                    <Skeleton className="my-0.5 h-4 w-40" />
                  </KeyValueItem>
                ))}
              </KeyValue>
            </CardContent>
          </Card>
          <RowsSkeleton rows={[{ label: "Endpoint URL" }, { label: "Description" }]} />
        </PageBody>
      </PageFrame>
    );
  }
  if (query.isError) {
    if (isFailure(query.error) && query.error.status === 404) return <NotFound />;
    return (
      <PageFrame>
        <ErrorBlock
          onRetry={() => void query.refetch()}
          error={query.error}
          retrying={query.isFetching}
        />
      </PageFrame>
    );
  }
  const webhook = query.data;
  const status = endpointStatus(webhook);
  return (
    <PageFrame>
      <div className="flex max-w-[720px] flex-col gap-3">
        <BackLink projectId={projectId} />
        <PageHeader
          title={
            <span
              className="block truncate font-mono tracking-normal"
              title={webhook.url}
              dir="ltr"
            >
              <span className="sr-only">Webhook </span>
              {middleTruncate(webhook.url, 52)}
            </span>
          }
          description={
            webhook.description ? <span dir="auto">{webhook.description}</span> : undefined
          }
          actions={<TestButton webhook={webhook} projectId={projectId} />}
        />
      </div>
      <PageBody>
        {webhook.disabledReason === "failing" ? (
          <Note tone="warn">
            We stopped sending after 3 days of failures. Fix the endpoint, send a test, then turn it
            back on.
          </Note>
        ) : webhook.disabledReason === "gone" ? (
          <Note tone="warn">
            The endpoint answered 410 Gone, so we stopped sending. Turn it back on once it accepts
            events again.
          </Note>
        ) : null}
        <Card>
          <CardContent className="py-4">
            <KeyValue stack>
              <KeyValueItem label="Status">
                <Badge variant={status.tone}>{status.label}</Badge>
              </KeyValueItem>
              <KeyValueItem label="Events">
                <span className="flex flex-wrap gap-1">
                  {webhook.events.map((e) => (
                    <Badge key={e} variant="neutral" className="font-mono text-[11px] font-normal">
                      {e}
                    </Badge>
                  ))}
                </span>
              </KeyValueItem>
              <KeyValueItem label="Last delivered">
                {webhook.lastSuccessAt ? <Time iso={webhook.lastSuccessAt} /> : "Never"}
              </KeyValueItem>
              <KeyValueItem label="Created">
                <Time iso={webhook.createdAt} />
              </KeyValueItem>
            </KeyValue>
          </CardContent>
          <div className="border-t border-border">
            <EnabledRow webhook={webhook} projectId={projectId} />
          </div>
        </Card>
        <AddressSection webhook={webhook} projectId={projectId} />
        <EventsSection webhook={webhook} projectId={projectId} />
        <SecretSection webhook={webhook} projectId={projectId} />
        <SettingsSection
          title="Deliveries"
          description="The last 30 days. Failed deliveries are retried 8 times over about a day."
        >
          <Deliveries projectId={projectId} webhookId={webhook.id} enabled={webhook.enabled} />
        </SettingsSection>
        <DangerZone>
          <DeleteRow webhook={webhook} projectId={projectId} />
        </DangerZone>
      </PageBody>
    </PageFrame>
  );
}

function BackLink({ projectId }: { projectId: string }) {
  return (
    <Link
      to="/p/$projectId/integrations"
      params={{ projectId }}
      className="relative -ml-1 inline-flex w-fit items-center gap-1 rounded-md px-1 text-control text-muted-foreground outline-hidden before:absolute before:-inset-y-[11px] before:inset-x-0 before:content-[''] hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring coarse:before:-inset-y-[13px]"
    >
      <ChevronLeft size={16} strokeWidth={1.5} aria-hidden="true" />
      Webhooks
    </Link>
  );
}

type Props = { webhook: WebhookEndpoint; projectId: string };

function AddressSection({ webhook, projectId }: Props) {
  const writeProps = useWriteProps();
  const actions = useWebhookActions(projectId);
  const toast = useToast();
  const saved = { url: webhook.url, description: webhook.description ?? "" };
  const form = useForm({
    schema: webhookEditSchema,
    initial: saved,
    submit: async (body) => {
      const patch: { url?: string; description?: string | null } = {};
      if (body.url !== undefined && body.url !== webhook.url) patch.url = body.url;
      const description = body.description ?? null;
      if (description !== webhook.description) patch.description = description;
      const next = await actions.update(webhook.id, patch);
      form.reset({ url: next.url, description: next.description ?? "" });
      toast("Changes saved");
    },
  });
  const dirty =
    form.values.url.trim() !== saved.url || form.values.description.trim() !== saved.description;
  return (
    <SettingsSection title="Endpoint">
      <form onSubmit={form.onSubmit} noValidate>
        <fieldset className="min-w-0" {...writeProps}>
          <Card>
            <CardRows>
              <FieldRow label="Endpoint URL" error={form.errors.url}>
                {({ id, describedBy }) => (
                  <Input
                    {...writeProps}
                    id={id}
                    aria-describedby={describedBy}
                    aria-invalid={form.errors.url ? true : undefined}
                    type="url"
                    inputMode="url"
                    value={form.values.url}
                    onChange={(e) => form.set("url", e.target.value)}
                    onBlur={() => form.touch("url")}
                    autoComplete="off"
                    spellCheck={false}
                    maxLength={2048}
                    className="font-mono"
                  />
                )}
              </FieldRow>
              <FieldRow label="Description" error={form.errors.description}>
                {({ id, describedBy }) => (
                  <Input
                    {...writeProps}
                    id={id}
                    aria-describedby={describedBy}
                    aria-invalid={form.errors.description ? true : undefined}
                    value={form.values.description}
                    onChange={(e) => form.set("description", e.target.value)}
                    onBlur={() => form.touch("description")}
                    autoComplete="off"
                    maxLength={100}
                  />
                )}
              </FieldRow>
            </CardRows>
            {form.formError ? (
              <div className="border-t border-border px-4 py-3">
                <Note tone="error" role="alert">
                  {form.formError}
                </Note>
              </div>
            ) : null}
            <DirtyFooter
              dirty={dirty}
              pending={form.submitting}
              onCancel={() => form.reset(saved)}
            />
          </Card>
        </fieldset>
      </form>
    </SettingsSection>
  );
}

function EventsSection({ webhook, projectId }: Props) {
  const writeProps = useWriteProps();
  const actions = useWebhookActions(projectId);
  const toast = useToast();
  const id = useId();
  const form = useForm({
    schema: webhookEditSchema,
    initial: { events: webhook.events as WebhookEvent[] },
    submit: async (body) => {
      const next = await actions.update(webhook.id, { events: body.events });
      form.reset({ events: next.events });
      toast("Changes saved");
    },
  });
  const dirty =
    form.values.events.length !== webhook.events.length ||
    form.values.events.some((e) => !webhook.events.includes(e));
  return (
    <SettingsSection title="Events">
      <form onSubmit={form.onSubmit} noValidate>
        <fieldset className="min-w-0" {...writeProps}>
          <Card>
            <CardContent className="py-2">
              <EventsField
                id={id}
                legend="Send these events"
                all={WEBHOOK_EVENTS}
                value={form.values.events}
                onChange={(next) => form.set("events", next)}
                error={form.errors.events}
              />
            </CardContent>
            {form.formError ? (
              <div className="border-t border-border px-4 py-3">
                <Note tone="error" role="alert">
                  {form.formError}
                </Note>
              </div>
            ) : null}
            <DirtyFooter
              dirty={dirty}
              pending={form.submitting}
              onCancel={() => form.reset({ events: webhook.events })}
            />
          </Card>
        </fieldset>
      </form>
    </SettingsSection>
  );
}

function EnabledRow({ webhook, projectId }: Props) {
  const writeProps = useWriteProps();
  const actions = useWebhookActions(projectId);
  const toast = useToast();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const change = async (enabled: boolean) => {
    if (pending) return;
    setPending(true);
    setError(null);
    try {
      await actions.update(webhook.id, { enabled });
      toast(enabled ? "Webhook turned on" : "Webhook turned off");
    } catch (e) {
      setError(messageFor(e));
    } finally {
      setPending(false);
    }
  };
  return (
    <>
      <SwitchRow
        label="Send events"
        description={
          webhook.enabled
            ? webhook.lastSuccessAt
              ? "On: new events are queued and sent."
              : "No event delivered yet (test events don’t count)."
            : "Off: new events aren’t queued, and waiting ones were dropped."
        }
        checked={webhook.enabled}
        disabled={pending}
        {...writeProps}
        onCheckedChange={(c) => void change(c)}
      />
      {error ? (
        <div className="px-4 pb-3">
          <Note tone="error" role="alert">
            {error}
          </Note>
        </div>
      ) : null}
    </>
  );
}

function SecretSection({ webhook, projectId }: Props) {
  const writeProps = useWriteProps();
  const actions = useWebhookActions(projectId);
  const [secret, setSecret] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [rotating, setRotating] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // A new endpoint, or a rotation elsewhere, makes a shown secret stale.
  // biome-ignore lint/correctness/useExhaustiveDependencies: hide when the stored secret changes.
  useEffect(() => setSecret(null), [webhook.secretStart]);
  const reveal = async () => {
    if (pending) return;
    setPending(true);
    setError(null);
    try {
      setSecret(await actions.reveal(webhook.id));
      setConfirming(false);
    } catch (e) {
      setError(messageFor(e));
    } finally {
      setPending(false);
    }
  };
  return (
    <SettingsSection
      title="Signing secret"
      description="Each request carries a webhook-signature header made with this secret."
    >
      <Card>
        {secret ? (
          <CardContent className="flex flex-col gap-3 py-4">
            <SecretValue secret={secret} />
            <div>
              <Button variant="ghost" size="sm" onClick={() => setSecret(null)}>
                Hide secret
              </Button>
            </div>
          </CardContent>
        ) : (
          <SettingsRow
            control="auto"
            label={
              <span className="font-mono text-code font-normal">
                <span className="sr-only">Starts with </span>
                {webhook.secretStart}…
              </span>
            }
            description={
              webhook.previousSecretExpiresAt ? (
                <>
                  The previous secret also signs until{" "}
                  <Time iso={webhook.previousSecretExpiresAt} />.
                </>
              ) : (
                "Shown after you confirm. Rotate it if it leaked."
              )
            }
          >
            <Button variant="secondary" size="sm" onClick={() => setConfirming(true)}>
              Reveal
            </Button>
            <Button variant="secondary" size="sm" {...writeProps} onClick={() => setRotating(true)}>
              Rotate secret
            </Button>
          </SettingsRow>
        )}
        {secret && webhook.previousSecretExpiresAt ? (
          <p className="border-t border-border px-4 py-3 text-meta text-muted-foreground">
            The previous secret also signs until <Time iso={webhook.previousSecretExpiresAt} />.
          </p>
        ) : null}
      </Card>
      {error && !confirming ? (
        <Note tone="error" role="alert">
          {error}
        </Note>
      ) : null}
      <ConfirmDialog
        open={confirming}
        onClose={() => {
          setConfirming(false);
          setError(null);
        }}
        title="Reveal the signing secret?"
        confirmLabel="Reveal secret"
        onConfirm={reveal}
        pending={pending}
        error={confirming ? error : null}
      >
        <p>Anyone who sees the secret can forge events. Reveal it?</p>
      </ConfirmDialog>
      <RotateDialog
        open={rotating}
        onClose={() => setRotating(false)}
        webhook={webhook}
        projectId={projectId}
      />
    </SettingsSection>
  );
}

function RotateDialog({
  open,
  onClose,
  webhook,
  projectId,
}: {
  open: boolean;
  onClose: () => void;
  webhook: WebhookEndpoint;
  projectId: string;
}) {
  const actions = useWebhookActions(projectId);
  const [grace, setGrace] = useState("24");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The new secret: dialog state only, cleared on close.
  const [secret, setSecret] = useState<string | null>(null);
  useEffect(() => {
    if (open) {
      setGrace("24");
      setError(null);
      setSecret(null);
    }
  }, [open]);
  const close = () => {
    setSecret(null);
    onClose();
  };
  const rotate = async (event: React.FormEvent) => {
    event.preventDefault();
    if (pending) return;
    setPending(true);
    setError(null);
    try {
      setSecret(await actions.rotate(webhook.id, Number(grace)));
    } catch (e) {
      setError(messageFor(e));
    } finally {
      setPending(false);
    }
  };
  if (secret) {
    return (
      <FormDialog
        open={open}
        onClose={close}
        title="Secret rotated"
        shownOnce
        actions={
          <Button data-autofocus onClick={close}>
            Done
          </Button>
        }
      >
        <div className="flex flex-col gap-4">
          <SecretValue secret={secret} label="New signing secret" />
          <p className="text-meta text-muted-foreground">
            {grace === "0"
              ? "The old secret stopped working."
              : "Until then, requests carry two signatures: one with each secret."}
          </p>
        </div>
      </FormDialog>
    );
  }
  return (
    <FormDialog
      open={open}
      onClose={close}
      title="Rotate secret"
      description="A new secret signs every request from now on. Update your receiver before the old one stops."
      actions={
        <>
          <Button variant="secondary" onClick={close}>
            Cancel
          </Button>
          <Button type="submit" form="rotate-form" pending={pending} pendingLabel="Rotating…">
            Rotate secret
          </Button>
        </>
      }
    >
      <form id="rotate-form" onSubmit={rotate} noValidate className="flex flex-col gap-4">
        <SelectField
          label="Old secret stops working"
          value={grace}
          onChange={(e) => setGrace(e.target.value)}
        >
          {GRACE_OPTIONS.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </SelectField>
        {error ? (
          <Note tone="error" role="alert">
            {error}
          </Note>
        ) : null}
      </form>
    </FormDialog>
  );
}

function TestButton({ webhook, projectId }: Props) {
  const writeProps = useWriteProps();
  const actions = useWebhookActions(projectId);
  const toast = useToast();
  const [pending, setPending] = useState(false);
  const send = async () => {
    if (pending) return;
    setPending(true);
    try {
      const delivery = await actions.sendTest(webhook.id);
      toast(testResult(delivery));
    } catch (e) {
      toast(messageFor(e));
    } finally {
      setPending(false);
    }
  };
  return (
    <Button
      variant="secondary"
      {...writeProps}
      onClick={send}
      pending={pending}
      pendingLabel="Sending…"
    >
      Send test event
    </Button>
  );
}

function DeleteRow({ webhook, projectId }: Props) {
  const actions = useWebhookActions(projectId);
  const navigate = useNavigate();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const host = hostOf(webhook.url);
  const remove = async () => {
    if (pending) return;
    setPending(true);
    setError(null);
    try {
      await actions.remove(webhook.id);
      toast("Webhook deleted");
      void navigate({ to: "/p/$projectId/integrations", params: { projectId } });
    } catch (e) {
      setError(messageFor(e));
      setPending(false);
    }
  };
  return (
    <>
      <DangerRow
        title="Delete webhook"
        description="Overmark stops sending to this endpoint and forgets its delivery log."
        action={
          <Button variant="destructive" onClick={() => setOpen(true)}>
            Delete webhook
          </Button>
        }
      />
      <ConfirmDialog
        open={open}
        onClose={() => {
          setOpen(false);
          setError(null);
        }}
        title="Delete this webhook?"
        confirmLabel="Delete webhook"
        onConfirm={remove}
        pending={pending}
        error={error}
        typeToConfirm={host}
      >
        <p>
          Overmark stops sending to <span className="font-mono">{host}</span> and forgets its
          delivery log.
        </p>
      </ConfirmDialog>
    </>
  );
}
