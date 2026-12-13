import type { Person } from "@overmark/shared";
import {
  applyEdit,
  findTrigger,
  insertMention,
  type MentionModel,
} from "@overmark/shared/mention-ranges";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { isFailure } from "../api/errors";
import * as S from "../core/strings";
import { usePart } from "./part";

// The comment field with `@` autocomplete (widget design §7.4): a <textarea> showing `@Name`;
// which person that is lives in the model. ARIA combobox with a listbox under the field.

const DEBOUNCE = 150;
let seq = 0;

export interface MentionInputProps {
  model: MentionModel;
  onChange(model: MentionModel): void;
  /** Cmd/Ctrl+Enter. */
  onSubmit(): void;
  label: string;
  placeholder: string;
  minRows: number;
  maxRows: number;
  /** Mentions allowed (`session.can.mention`). */
  mentions: boolean;
  describedBy?: string;
  invalid?: boolean;
  autoFocus?: boolean;
  /** Called with the textarea, so the parent can focus it. */
  inputRef?: (el: HTMLTextAreaElement | null) => void;
  /** Escape with the list closed. */
  onEscape?(): boolean | undefined;
}

export function MentionInput(props: MentionInputProps) {
  const part = usePart();
  const ref = useRef<HTMLTextAreaElement>(null);
  const [id] = useState(() => `om-mi-${++seq}`);
  const [trigger, setTrigger] = useState<{ start: number; query: string } | null>(null);
  const [options, setOptions] = useState<Person[] | null>(null);
  const [active, setActive] = useState(0);
  const caretAfter = useRef<number | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  // Grow from minRows to maxRows with the content.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    // `.input` has 7 px padding and a 1 px border on each side (controls.css).
    const line = Number.parseFloat(getComputedStyle(el).lineHeight) || 20;
    el.style.setProperty("height", "auto");
    const rows = Math.min(
      props.maxRows * line,
      Math.max(props.minRows * line, el.scrollHeight - 14),
    );
    el.style.setProperty("height", `${Math.ceil(rows + 16)}px`);
    if (caretAfter.current !== null) {
      el.setSelectionRange(caretAfter.current, caretAfter.current);
      caretAfter.current = null;
    }
  }, [props.model.text]);

  // A layout effect, so a parent's layout effect can focus the field on its first render.
  useLayoutEffect(() => {
    props.inputRef?.(ref.current);
    if (props.autoFocus) ref.current?.focus({ preventScroll: true });
    return () => props.inputRef?.(null);
  }, []);

  useEffect(() => {
    clearTimeout(timer.current);
    if (!trigger || !props.mentions) {
      setOptions(null);
      return;
    }
    let live = true;
    timer.current = setTimeout(async () => {
      try {
        const people = await part.people.search(trigger.query);
        if (live) {
          setOptions(people.slice(0, 20));
          setActive(0);
        }
      } catch (error) {
        if (live && !(isFailure(error) && error.code === "aborted")) setOptions([]);
      }
    }, DEBOUNCE);
    return () => {
      live = false;
      clearTimeout(timer.current);
    };
  }, [trigger?.start, trigger?.query, props.mentions]);

  const open = Boolean(trigger && options);

  // A list that opens upwards (reply box) stays below the layer's header, so it never covers
  // the thread's controls (deviation C10).
  const list = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = list.current;
    const head = ref.current?.closest(".layer")?.querySelector(".thread-head");
    if (!el || !head || !ref.current) return;
    const room = ref.current.getBoundingClientRect().top - head.getBoundingClientRect().bottom;
    el.style.setProperty("max-height", `${Math.max(44, Math.floor(room - 8))}px`);
  });

  const update = (el: HTMLTextAreaElement) => {
    const next = applyEdit(props.model, el.value);
    props.onChange(next);
    setTrigger(props.mentions ? findTrigger(next, el.selectionStart ?? el.value.length) : null);
  };

  const choose = (p: Person) => {
    if (!trigger) return;
    const caret = ref.current?.selectionStart ?? props.model.text.length;
    const { model, caret: at } = insertMention(props.model, trigger.start, caret, p);
    caretAfter.current = at;
    props.onChange(model);
    setTrigger(null);
    setOptions(null);
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (open && options) {
      const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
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
      props.onSubmit();
      return;
    }
    if (e.key === "Escape" && props.onEscape?.()) {
      e.preventDefault();
      e.stopPropagation();
    }
  };

  const listId = `${id}-list`;
  const optionId = (i: number) => `${id}-opt-${i}`;
  // A textarea that is an ARIA combobox (§7.4); Preact's types only allow role="textbox".
  const combobox: Record<string, string | undefined> = {
    role: "combobox",
    "aria-autocomplete": "list",
    "aria-expanded": open ? "true" : "false",
    "aria-controls": open ? listId : undefined,
    "aria-activedescendant": open && options?.length ? optionId(active) : undefined,
  };
  return (
    <div class="mention-input">
      <textarea
        ref={ref}
        class="input textarea"
        rows={props.minRows}
        value={props.model.text}
        placeholder={props.placeholder}
        aria-label={props.label}
        aria-describedby={props.describedBy}
        aria-invalid={props.invalid || undefined}
        {...(props.mentions ? combobox : {})}
        spellcheck
        onInput={(e) => update(e.currentTarget)}
        onKeyDown={onKeyDown}
        onClick={(e) =>
          setTrigger(
            props.mentions ? findTrigger(props.model, e.currentTarget.selectionStart) : null,
          )
        }
        onBlur={() => setTimeout(() => setTrigger(null), 150)}
      />
      {open && options && (
        <div ref={list} class="mention-list" id={listId} role="listbox" aria-label={S.mentionList}>
          {options.length === 0 ? (
            <p class="mention-empty">{S.mentionNone}</p>
          ) : (
            options.map((p, i) => (
              // Options are chosen with the keys on the field (aria-activedescendant) or a tap.
              // biome-ignore lint/a11y/useFocusableInteractive: focus stays in the textarea
              <div
                key={`${p.type}:${p.id}`}
                id={optionId(i)}
                role="option"
                aria-selected={i === active}
                class={`mention-option${i === active ? " active" : ""}`}
                onPointerDown={(e) => {
                  e.preventDefault();
                  choose(p);
                }}
                onPointerMove={() => setActive(i)}
              >
                <span class="name truncate user-text" dir="auto">
                  {p.name}
                </span>
                {p.type === "guest" ? (
                  <span class="chip">{S.guestRole}</span>
                ) : p.staff ? (
                  <span class="chip">{S.team}</span>
                ) : null}
              </div>
            ))
          )}
        </div>
      )}
    </div>
  );
}
