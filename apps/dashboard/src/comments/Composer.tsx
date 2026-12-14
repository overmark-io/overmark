import { COMMENT_LIMITS } from "@overmark/shared/limits";
import { emptyModel, type MentionModel, toBody } from "@overmark/shared/mention-ranges";
import { useId, useRef, useState } from "react";
import { Button } from "#components/button";
import { Kbd } from "#components/ui/kbd";
import { cn } from "#lib/utils";
import { FINE_POINTER, isApple, useMedia } from "../lib/media";
import { useWriteProps } from "../shell/billing-access";
import { MentionInput, type MentionInputHandle } from "./MentionInput";

// The reply box: a card (shadow-1, radius 10) holding a bare mention field that grows, and a
// bottom row with "Reply" (28 px ink), the ⌘↵ hint on fine pointers only while there is text to
// send, and a character count from 9 000. Drafts are kept per thread for this tab (memory only),
// so switching threads does not lose text. Sending clears the field at once; the text lives on in
// the pending row until the server has it (Retry keeps it on failure).

const drafts = new Map<string, MentionModel>();
const COUNT_FROM = 9000;

export function Composer({
  threadId,
  projectId,
  onSend,
}: {
  threadId: string;
  projectId: string;
  onSend: (model: MentionModel, body: string) => void;
}) {
  const writeProps = useWriteProps();
  const [model, setModel] = useState<MentionModel>(() => drafts.get(threadId) ?? emptyModel());
  const input = useRef<MentionInputHandle>(null);
  const fine = useMedia(FINE_POINTER);
  const countId = useId();
  const length = toBody(model).length;
  const tooLong = length > COMMENT_LIMITS.body;
  const empty = model.text.trim() === "";

  const change = (next: MentionModel) => {
    setModel(next);
    if (next.text) drafts.set(threadId, next);
    else drafts.delete(threadId);
  };

  const send = () => {
    if (writeProps.disabled || empty || tooLong) return;
    onSend(model, toBody(model));
    change(emptyModel());
    input.current?.focus();
  };

  return (
    <form
      className="flex flex-col rounded-lg bg-background shadow-1 transition-[box-shadow] duration-(--dur-1) focus-within:shadow-[0_0_0_1px_var(--ring),0_0_0_4px_color-mix(in_oklch,var(--ring)_20%,transparent)] has-aria-invalid:shadow-[0_0_0_1px_var(--destructive)]"
      onSubmit={(e) => {
        e.preventDefault();
        send();
      }}
    >
      <MentionInput
        ref={input}
        projectId={projectId}
        model={model}
        onChange={change}
        onSubmit={send}
        label="Reply"
        placeholder={writeProps["aria-description"] ?? "Reply…"}
        minRows={1}
        maxRows={8}
        listSide="above"
        className="border-0 bg-transparent px-3 pt-2.5 focus-visible:shadow-none"
        invalid={tooLong}
        describedBy={length >= COUNT_FROM ? countId : undefined}
      />
      <div className="flex items-center justify-end gap-3 px-2 pb-2">
        {length >= COUNT_FROM ? (
          <span
            id={countId}
            className={cn(
              "text-meta tabular-nums",
              tooLong ? "text-destructive" : "text-muted-foreground",
            )}
          >
            {length.toLocaleString()} / {COMMENT_LIMITS.body.toLocaleString()}
          </span>
        ) : null}
        {fine && !empty ? (
          <Kbd aria-hidden="true" className="font-sans text-meta text-foreground">
            {isApple() ? "⌘ ↵" : "Ctrl ↵"}
          </Kbd>
        ) : null}
        <Button type="submit" size="sm" disabled={empty || tooLong} {...writeProps}>
          Reply
        </Button>
      </div>
    </form>
  );
}
