import type { WebhookEvent } from "@overmark/shared/types";
import { CheckboxField } from "#components/checkbox-field";
import { FieldMessage } from "#components/field-message";
import { FieldLegend, FieldSet } from "#components/ui/field";
import { EVENT_LABELS } from "./format";

// The six webhook events as checkboxes (MCP and webhooks design §4.2), with the event name in
// mono under each label so it matches the payload's `type`.

export function EventsField({
  all,
  value,
  onChange,
  error,
  id,
  legend = "Events",
}: {
  all: readonly WebhookEvent[];
  value: readonly WebhookEvent[];
  onChange: (next: WebhookEvent[]) => void;
  error?: string | null;
  id: string;
  legend?: string;
}) {
  const errorId = `${id}-error`;
  return (
    <FieldSet className="gap-0" aria-describedby={error ? errorId : undefined}>
      <FieldLegend variant="label" className="mb-1">
        {legend}
      </FieldLegend>
      {all.map((event) => (
        <CheckboxField
          key={event}
          label={EVENT_LABELS[event]}
          description={<span className="font-mono text-code">{event}</span>}
          checked={value.includes(event)}
          onCheckedChange={(c) =>
            onChange(
              c === true
                ? all.filter((e) => e === event || value.includes(e))
                : value.filter((e) => e !== event),
            )
          }
        />
      ))}
      {error ? <FieldMessage id={errorId}>{error}</FieldMessage> : null}
    </FieldSet>
  );
}
