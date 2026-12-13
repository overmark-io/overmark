import type { WebhookDelivery, WebhookEndpoint, WebhookEvent } from "@overmark/shared/types";
import { useEffect, useId, useState } from "react";
import { Button } from "#components/button";
import { FormDialog } from "#components/form-dialog";
import { Note } from "#components/note";
import { TextField } from "#components/text-field";
import { useToast } from "#components/toast";
import { messageFor } from "../../api/messages";
import { useForm } from "../../lib/form";
import { WEBHOOK_DEFAULT_EVENTS, WEBHOOK_EVENTS, webhookSchema } from "../../lib/schemas";
import { EventsField } from "./EventsField";
import { testResult } from "./format";
import { SecretValue } from "./SecretValue";
import { useWebhookActions } from "./use-webhooks";

// Add endpoint (MCP and webhooks design §4.2): URL, description, events (the defaults checked).
// A refused URL lands on the URL field. Then the secret once (it can be revealed later), with
// "Send test event". The secret is state inside the dialog's content and goes when it closes.

export function CreateWebhookDialog({
  open,
  onClose,
  projectId,
  onOpenDetail,
}: {
  open: boolean;
  onClose: () => void;
  projectId: string;
  onOpenDetail: (webhookId: string) => void;
}) {
  const [created, setCreated] = useState<{ webhook: WebhookEndpoint; secret: string } | null>(null);
  const close = () => {
    setCreated(null);
    onClose();
  };
  if (created) {
    return (
      <CreatedStep
        open={open}
        onClose={close}
        projectId={projectId}
        webhook={created.webhook}
        secret={created.secret}
        onOpenDetail={() => {
          const id = created.webhook.id;
          close();
          onOpenDetail(id);
        }}
      />
    );
  }
  return <CreateStep open={open} onClose={close} projectId={projectId} onCreated={setCreated} />;
}

function CreateStep({
  open,
  onClose,
  projectId,
  onCreated,
}: {
  open: boolean;
  onClose: () => void;
  projectId: string;
  onCreated: (r: { webhook: WebhookEndpoint; secret: string }) => void;
}) {
  const actions = useWebhookActions(projectId);
  const eventsId = useId();
  const form = useForm({
    schema: webhookSchema,
    initial: {
      url: "",
      description: "",
      events: [...WEBHOOK_DEFAULT_EVENTS] as WebhookEvent[],
    },
    submit: async (body) => {
      const res = await actions.create(body);
      onCreated(res);
    },
  });
  const { reset } = form;
  useEffect(() => {
    if (open) reset();
  }, [open, reset]);
  return (
    <FormDialog
      open={open}
      onClose={onClose}
      title="Add endpoint"
      actions={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="submit"
            form="webhook-form"
            pending={form.submitting}
            pendingLabel="Adding…"
          >
            Add endpoint
          </Button>
        </>
      }
    >
      <form id="webhook-form" onSubmit={form.onSubmit} noValidate className="flex flex-col gap-5">
        <TextField
          label="Endpoint URL"
          type="url"
          inputMode="url"
          placeholder="https://example.com/hook"
          value={form.values.url}
          onChange={(e) => form.set("url", e.target.value)}
          onBlur={() => form.touch("url")}
          error={form.errors.url}
          description="Overmark sends a POST with JSON to this address. Public addresses only."
          autoComplete="off"
          spellCheck={false}
          maxLength={2048}
          inputClassName="font-mono"
        />
        <TextField
          label="Description"
          description="Optional, for you: what listens here."
          value={form.values.description}
          onChange={(e) => form.set("description", e.target.value)}
          onBlur={() => form.touch("description")}
          error={form.errors.description}
          autoComplete="off"
          maxLength={100}
        />
        <EventsField
          id={eventsId}
          all={WEBHOOK_EVENTS}
          value={form.values.events}
          onChange={(next) => form.set("events", next)}
          error={form.errors.events}
        />
        {form.formError ? (
          <Note tone="error" role="alert">
            {form.formError}
          </Note>
        ) : null}
      </form>
    </FormDialog>
  );
}

function CreatedStep({
  open,
  onClose,
  projectId,
  webhook,
  secret,
  onOpenDetail,
}: {
  open: boolean;
  onClose: () => void;
  projectId: string;
  webhook: WebhookEndpoint;
  secret: string;
  onOpenDetail: () => void;
}) {
  const actions = useWebhookActions(projectId);
  const toast = useToast();
  const [sending, setSending] = useState(false);
  const [result, setResult] = useState<WebhookDelivery | null>(null);
  const [error, setError] = useState<string | null>(null);
  const send = async () => {
    if (sending) return;
    setSending(true);
    setError(null);
    try {
      const delivery = await actions.sendTest(webhook.id);
      actions.refreshEndpoint(webhook.id);
      setResult(delivery);
      toast(testResult(delivery));
    } catch (e) {
      setError(messageFor(e));
    } finally {
      setSending(false);
    }
  };
  return (
    <FormDialog
      open={open}
      onClose={onClose}
      title="Endpoint added"
      shownOnce
      actions={
        <>
          <Button variant="secondary" onClick={onOpenDetail}>
            Open endpoint
          </Button>
          <Button data-autofocus onClick={onClose}>
            Done
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <SecretValue secret={secret} />
        <p className="text-meta text-muted-foreground">
          You can reveal the secret again on the endpoint’s page.
        </p>
        <div className="flex flex-wrap items-center gap-3">
          <Button variant="secondary" onClick={send} pending={sending} pendingLabel="Sending…">
            Send test event
          </Button>
          {result ? (
            <span
              className={result.status === "delivered" ? "text-ok" : "text-destructive"}
              role="status"
            >
              {testResult(result)}
            </span>
          ) : null}
        </div>
        {error ? (
          <Note tone="error" role="alert">
            {error}
          </Note>
        ) : null}
      </div>
    </FormDialog>
  );
}
