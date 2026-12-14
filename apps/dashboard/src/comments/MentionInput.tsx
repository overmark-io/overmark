import {
  applyEdit,
  findTrigger,
  insertMention,
  type MentionModel,
} from "@overmark/shared/mention-ranges";
import type { Person } from "@overmark/shared/types";
import { useQueryClient } from "@tanstack/react-query";
import {
  type KeyboardEvent,
  type Ref,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { Badge } from "#components/ui/badge";
import { Command, CommandItem, CommandList } from "#components/ui/command";
import { Popover, PopoverAnchor, PopoverContent } from "#components/ui/popover";
import { Textarea } from "#components/ui/textarea";
import { cn } from "#lib/utils";
import { useSignedInMe } from "../api/queries/me";
import { useWriteProps } from "../shell/billing-access";
import { searchPeople } from "./people";

// The comment field with `@` autocomplete (dashboard design §6.4; restyle design §6.3), a port of
// the widget's model (W §7.4): a <textarea> showing `@Name`; which person that is lives in the
// ranges of the model, and only what is sent carries `@[user:id]` tokens. The textarea stays the
// ARIA combobox (focus never leaves it); the list is a Popover anchored to the field with a
// Command list inside, filtered by the server (`shouldFilter={false}`). ↓ ↑ Enter Tab Esc;
// Cmd/Ctrl+Enter submits.

const DEBOUNCE = 150;

export interface MentionInputHandle {
  focus: () => void;
}

export interface MentionInputProps {
  projectId: string;
  model: MentionModel;
  onChange: (model: MentionModel) => void;
  onSubmit: () => void;
  label: string;
  placeholder?: string;
  minRows?: number;
  maxRows?: number;
  describedBy?: string;
  invalid?: boolean;
  autoFocus?: boolean;
  /** Escape with the list closed (cancel an edit). */
  onEscape?: () => void;
  /** Where the list opens: above for the reply box at the bottom of the thread. */
  listSide?: "below" | "above";
  /** Extra classes for the textarea (the composer draws it bare inside its card). */
  className?: string;
  ref?: Ref<MentionInputHandle>;
}

export function MentionInput({
  projectId,
  model,
  onChange,
  onSubmit,
  label,
  placeholder,
  minRows = 1,
  maxRows = 8,
  describedBy,
  invalid,
  autoFocus,
  onEscape,
  listSide = "below",
  className,
  ref,
}: MentionInputProps) {
  const writeProps = useWriteProps();
  const qc = useQueryClient();
  const me = useSignedInMe();
  const field = useRef<HTMLTextAreaElement>(null);
  const [trigger, setTrigger] = useState<{ start: number; query: string } | null>(null);
  const [options, setOptions] = useState<Person[] | null>(null);
  const [active, setActive] = useState(0);
  const [activeId, setActiveId] = useState<string | undefined>(undefined);
  const [listId, setListId] = useState<string | undefined>(undefined);
  const listRef = useRef<HTMLDivElement>(null);
  const anchor = useRef<HTMLDivElement>(null);
  const caretAfter = useRef<number | null>(null);

  useImperativeHandle(ref, () => ({ focus: () => field.current?.focus() }), []);

  // Grows from minRows to maxRows with the content.
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-measured whenever the text changes
  useLayoutEffect(() => {
    const el = field.current;
    if (!el) return;
    const style = getComputedStyle(el);
    const line = Number.parseFloat(style.lineHeight) || 20;
    const chrome =
      Number.parseFloat(style.paddingTop) +
        Number.parseFloat(style.paddingBottom) +
        Number.parseFloat(style.borderTopWidth) +
        Number.parseFloat(style.borderBottomWidth) || 0;
    el.style.height = "auto";
    const content = Math.min(maxRows * line, Math.max(minRows * line, el.scrollHeight - chrome));
    el.style.height = `${Math.ceil(content + chrome)}px`;
    el.style.overflowY = el.scrollHeight - chrome > maxRows * line + 1 ? "auto" : "hidden";
    if (caretAfter.current !== null) {
      el.setSelectionRange(caretAfter.current, caretAfter.current);
      caretAfter.current = null;
    }
  }, [model.text, minRows, maxRows]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: on mount only
  useLayoutEffect(() => {
    const el = field.current;
    if (!autoFocus || !el) return;
    el.focus({ preventScroll: true });
    // Editing starts at the end of the text.
    el.setSelectionRange(el.value.length, el.value.length);
  }, []);

  useEffect(() => {
    if (!trigger) {
      setOptions(null);
      return;
    }
    let live = true;
    const timer = setTimeout(() => {
      searchPeople(qc, me.user.id, projectId, trigger.query)
        .then((people) => {
          if (!live) return;
          setOptions(people.slice(0, 20));
          setActive(0);
        })
        .catch(() => {
          if (live) setOptions([]);
        });
    }, DEBOUNCE);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [trigger, qc, me.user.id, projectId]);

  const open = Boolean(trigger && options);

  const update = (el: HTMLTextAreaElement) => {
    const next = applyEdit(model, el.value);
    onChange(next);
    const t = findTrigger(next, el.selectionStart ?? el.value.length);
    setTrigger((prev) => (prev?.start === t?.start && prev?.query === t?.query ? prev : t));
  };

  const choose = (p: Person) => {
    if (!trigger) return;
    const caret = field.current?.selectionStart ?? model.text.length;
    const { model: next, caret: at } = insertMention(model, trigger.start, caret, p);
    caretAfter.current = at;
    onChange(next);
    setTrigger(null);
    setOptions(null);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (open && options) {
      const step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
      if (step) {
        e.preventDefault();
        const n = options.length;
        if (n) setActive((a) => (a + step + n) % n);
        return;
      }
      if (
        (e.key === "Enter" || e.key === "Tab") &&
        !e.shiftKey &&
        !e.metaKey &&
        !e.ctrlKey &&
        options[active]
      ) {
        e.preventDefault();
        choose(options[active] as Person);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setTrigger(null);
        setOptions(null);
        return;
      }
    }
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      onSubmit();
      return;
    }
    if (e.key === "Escape" && onEscape) {
      e.preventDefault();
      e.stopPropagation();
      onEscape();
    }
  };

  const keyOf = (p: Person) => `${p.type}:${p.id}`;
  // cmdk names the list and its options itself (an `id` passed to it is overwritten, review S1):
  // read the real ids from the drawn list, so the field's aria-controls names the listbox and
  // aria-activedescendant follows the active option. The popover's content mounts a frame after
  // `open` turns true, so this retries for a few frames until the list is there.
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-read whenever the list or the active option changes
  useLayoutEffect(() => {
    let frame = 0;
    const read = (tries: number) => {
      const list = open ? listRef.current : null;
      const el = list?.querySelector<HTMLElement>("[cmdk-item][data-selected=true]") ?? null;
      if (open && (!list || (options?.length && !el)) && tries > 0) {
        frame = requestAnimationFrame(() => read(tries - 1));
        return;
      }
      el?.scrollIntoView?.({ block: "nearest" });
      setListId(list?.id || undefined);
      setActiveId(el?.id || undefined);
    };
    read(10);
    return () => cancelAnimationFrame(frame);
  }, [open, options, active]);
  return (
    <Popover open={open} onOpenChange={(next) => (next ? undefined : setTrigger(null))}>
      <PopoverAnchor asChild>
        <div ref={anchor} className="relative">
          <Textarea
            {...writeProps}
            ref={field}
            className={cn(
              "min-h-8 resize-none py-[5px] text-read [field-sizing:fixed] coarse:min-h-11 coarse:py-[9px]",
              className,
            )}
            rows={minRows}
            value={model.text}
            placeholder={placeholder}
            aria-label={label}
            aria-describedby={describedBy}
            aria-invalid={invalid || undefined}
            role="combobox"
            aria-autocomplete="list"
            aria-expanded={open}
            aria-controls={open ? listId : undefined}
            aria-activedescendant={open ? activeId : undefined}
            spellCheck
            onChange={(e) => update(e.currentTarget)}
            onKeyDown={onKeyDown}
            onClick={(e) => setTrigger(findTrigger(model, e.currentTarget.selectionStart))}
            onBlur={() => setTimeout(() => setTrigger(null), 150)}
          />
        </div>
      </PopoverAnchor>
      <PopoverContent
        side={listSide === "above" ? "top" : "bottom"}
        align="start"
        avoidCollisions={false}
        // Not a dialog: focus never leaves the field; the listbox inside is what is announced.
        role="presentation"
        className="w-(--radix-popover-trigger-width) max-w-none p-0"
        onOpenAutoFocus={(e) => e.preventDefault()}
        onCloseAutoFocus={(e) => e.preventDefault()}
        onInteractOutside={(e) => {
          if (anchor.current?.contains(e.target as Node)) e.preventDefault();
        }}
      >
        <Command
          shouldFilter={false}
          value={options?.[active] ? keyOf(options[active] as Person) : ""}
          onValueChange={(v) => {
            const i = options?.findIndex((p) => keyOf(p) === v) ?? -1;
            if (i >= 0) setActive(i);
          }}
          className="rounded-lg"
        >
          <CommandList ref={listRef} label="People to mention" className="max-h-60">
            {options?.length === 0 ? (
              <p className="px-2 py-2 text-meta text-muted-foreground">No one matches.</p>
            ) : (
              options?.map((p) => (
                <CommandItem
                  key={keyOf(p)}
                  value={keyOf(p)}
                  // Focus stays in the field: choose on press, before it blurs.
                  onPointerDown={(e) => {
                    e.preventDefault();
                    choose(p);
                  }}
                >
                  <span className="name min-w-0 flex-1" dir="auto" title={p.name}>
                    {p.name}
                  </span>
                  {p.type === "guest" ? (
                    <Badge variant="outline">Guest</Badge>
                  ) : p.staff ? (
                    <Badge variant="outline">Team</Badge>
                  ) : null}
                </CommandItem>
              ))
            )}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
