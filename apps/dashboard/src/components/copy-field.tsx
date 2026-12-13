import { Check, Copy } from "lucide-react";
import { useId, useRef } from "react";
import { Button } from "#components/ui/button";
import { FieldError } from "#components/ui/field";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "#components/ui/input-group";
import { Label } from "#components/ui/label";
import { useScrollFocusable } from "#hooks/use-scroll-focusable";
import { cn } from "#lib/utils";
import { copyMessage, useCopied } from "./use-copied";

// A read-only value with a copy button (restyle design §6.3; dashboard design §2.6): the field
// keeps its label ("Invite link"), copying announces "Copied" politely, and a refused clipboard
// selects the text and says so. The value lives in the caller's state only.

export function CopyField({
  label,
  value,
  copyLabel,
  mono = true,
}: {
  label: string;
  value: string;
  /** "Copy invite link", "Copy API key". */
  copyLabel: string;
  mono?: boolean;
}) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const { state, copy } = useCopied(value);
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      <InputGroup>
        <InputGroupInput
          ref={input}
          id={id}
          readOnly
          value={value}
          spellCheck={false}
          className={cn(mono && "font-mono")}
          onFocus={(e) => e.currentTarget.select()}
        />
        <InputGroupAddon align="inline-end">
          <InputGroupButton
            size="sm"
            aria-label={copyLabel}
            onClick={async () => {
              if (!(await copy())) input.current?.select();
            }}
            className="coarse:h-9 coarse:before:-inset-y-1"
          >
            {state === "copied" ? (
              <Check strokeWidth={1.5} className="text-ok" />
            ) : (
              <Copy strokeWidth={1.5} />
            )}
            <span aria-hidden="true">{state === "copied" ? "Copied" : "Copy"}</span>
          </InputGroupButton>
        </InputGroupAddon>
      </InputGroup>
      {state === "failed" ? <FieldError>{copyMessage(state)}</FieldError> : null}
      <span className="sr-only" role="status" aria-live="polite">
        {state === "copied" ? copyMessage(state) : ""}
      </span>
    </div>
  );
}

/**
 * A code block with a Copy button (the install snippet, dashboard design §5.4). The code wraps
 * inside the block (`overflow-wrap: anywhere`, like `CodeValue`), clear of the button: it never
 * runs under the button and out the other side (review N4).
 */
export function CodeBlock({
  value,
  copyLabel,
  label,
}: {
  value: string;
  copyLabel: string;
  label: string;
}) {
  const { state, copy } = useCopied(value);
  const pre = useRef<HTMLPreElement>(null);
  const tabIndex = useScrollFocusable(pre);
  return (
    <figure className="m-0 flex min-w-0 flex-col gap-1.5">
      <figcaption className="text-control">{label}</figcaption>
      <div className="relative min-w-0">
        <pre
          ref={pre}
          tabIndex={tabIndex}
          className="m-0 max-h-80 overflow-y-auto outline-hidden focus-visible:ring-2 focus-visible:ring-ring rounded-lg bg-muted py-3 pr-28 pl-3.5 font-mono text-code text-foreground whitespace-pre-wrap [overflow-wrap:anywhere]"
          dir="ltr"
        >
          <code>{value}</code>
        </pre>
        <Button
          variant="secondary"
          size="sm"
          aria-label={copyLabel}
          onClick={() => void copy()}
          className="absolute top-2 right-2"
        >
          {state === "copied" ? (
            <Check strokeWidth={1.5} className="text-ok" />
          ) : (
            <Copy strokeWidth={1.5} />
          )}
          <span aria-hidden="true">{state === "copied" ? "Copied" : "Copy"}</span>
        </Button>
      </div>
      {state === "failed" ? <FieldError>{copyMessage(state)}</FieldError> : null}
      <span className="sr-only" role="status" aria-live="polite">
        {state === "copied" ? copyMessage(state) : ""}
      </span>
    </figure>
  );
}
