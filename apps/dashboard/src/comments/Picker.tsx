import type { KeyboardEvent, ReactElement } from "react";
import { useReducer, useRef, useState } from "react";
import { Badge } from "#components/ui/badge";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
} from "#components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "#components/ui/popover";

// A searchable single choice in a popover (restyle design §6.3 PersonPicker; dashboard design
// §6.1 assignee and author filters, §6.2 assignee): Popover + Command. The search field is a
// combobox named after the picker over a listbox of options; ↓ ↑ Home End move, Enter chooses,
// Escape closes and returns focus to the trigger. Results come from the server (`onQuery`), so
// cmdk's own filter is off; fixed choices (Anyone, Me, …) stay on top while searching.
//
// The highlighted option is ours, not cmdk's (review B2): cmdk highlights the first item whenever
// the search changes, which is a fixed choice ("Unassign", "Anyone"), so type-then-Enter would
// choose it instead of the person typed. While a query is typed the first matching person is
// highlighted (nothing when no one matches, so Enter does nothing); with no query, the current
// choice. Only arrows, Home, End and the pointer move the highlight from there.

/** Matches no item: nothing highlighted. */
const NONE = "__none__";
const NAV_KEYS = new Set(["ArrowDown", "ArrowUp", "Home", "End"]);

export interface PickerOption {
  value: string;
  label: string;
  /** A badge after the label ("Guest", "Team"). */
  chip?: string | null;
  /** Fixed options (Anyone, Me, …) are listed first and kept while searching. */
  fixed?: boolean;
}

export function PersonPicker({
  label,
  children,
  options,
  value,
  onChoose,
  onQuery,
  onOpenChange,
  loading,
  align = "start",
  placeholder = "Search people",
}: {
  /** Names the popover, its search field and its list. */
  label: string;
  /** The trigger button (forwarded to `PopoverTrigger asChild`). */
  children: ReactElement;
  options: PickerOption[];
  value: string | null;
  onChoose: (option: PickerOption) => void;
  onQuery?: (q: string) => void;
  /** Opened or closed (the caller loads people only while open). */
  onOpenChange?: (open: boolean) => void;
  loading?: boolean;
  align?: "start" | "end";
  placeholder?: string;
}) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const term = q.trim().toLowerCase();
  const fixed = options.filter((o) => o.fixed);
  const people = options.filter(
    (o) => !o.fixed && (term === "" || o.label.toLowerCase().includes(term)),
  );
  // The highlight the person moved to since the query last changed.
  const [moved, setMoved] = useState<string | null>(null);
  const openChange = (next: boolean) => {
    setOpen(next);
    onOpenChange?.(next);
    if (!next) {
      setQ("");
      setMoved(null);
      onQuery?.("");
    }
  };
  // Choosing closes it like Escape does: the query is cleared and the caller told.
  const choose = (o: PickerOption) => {
    onChoose(o);
    openChange(false);
  };
  const keyOf = (o: PickerOption) => (o.fixed ? `fixed:${o.value}` : o.value);
  const shown = [...fixed, ...people].map(keyOf);
  const chosen = options.find((o) => o.value === (value ?? ""));
  const current = chosen && shown.includes(keyOf(chosen)) ? keyOf(chosen) : undefined;
  const highlight =
    moved !== null && shown.includes(moved)
      ? moved
      : term !== ""
        ? people[0]
          ? keyOf(people[0])
          : NONE
        : (current ?? shown[0] ?? NONE);
  // cmdk only re-reads a controlled value when it changes; a trailing space (trimmed by cmdk)
  // flips to make it re-read ours after it picked its own.
  const [resync, bump] = useReducer((n: number) => n + 1, 0);
  const intent = useRef(false);
  const markIntent = () => {
    intent.current = true;
    setTimeout(() => {
      intent.current = false;
    }, 0);
  };
  return (
    <Popover open={open} onOpenChange={openChange}>
      <PopoverTrigger asChild>{children}</PopoverTrigger>
      <PopoverContent align={align} aria-label={label} className="w-[280px] p-0">
        <Command
          shouldFilter={false}
          label={label}
          value={resync % 2 ? `${highlight} ` : highlight}
          onValueChange={(v) => {
            if (intent.current) setMoved(v);
            else bump();
          }}
          onKeyDown={(e: KeyboardEvent) => {
            if (
              NAV_KEYS.has(e.key) ||
              (e.ctrlKey && ["n", "p", "j", "k"].includes(e.key.toLowerCase()))
            )
              markIntent();
          }}
          onPointerMoveCapture={markIntent}
          loop
          className="rounded-lg"
        >
          <CommandInput
            aria-label={label}
            placeholder={placeholder}
            value={q}
            onValueChange={(v) => {
              setQ(v);
              setMoved(null);
              onQuery?.(v);
            }}
          />
          <CommandList label={label} aria-busy={loading || undefined}>
            {fixed.length ? (
              <CommandGroup>
                {fixed.map((o) => (
                  <PickerItem
                    key={`f:${o.value}`}
                    option={o}
                    checked={o.value === (value ?? "")}
                    onSelect={choose}
                  />
                ))}
              </CommandGroup>
            ) : null}
            {fixed.length && people.length ? <CommandSeparator className="my-1" /> : null}
            {people.length ? (
              <CommandGroup>
                {people.map((o) => (
                  <PickerItem
                    key={o.value}
                    option={o}
                    checked={o.value === value}
                    onSelect={choose}
                  />
                ))}
              </CommandGroup>
            ) : null}
            {people.length === 0 && (term !== "" || loading) ? (
              <p className="px-2 py-2 text-meta text-muted-foreground" role="status">
                {loading ? "Searching…" : "No one matches."}
              </p>
            ) : null}
            <CommandEmpty className="hidden" />
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

function PickerItem({
  option: o,
  checked,
  onSelect,
}: {
  option: PickerOption;
  checked: boolean;
  onSelect: (o: PickerOption) => void;
}) {
  return (
    <CommandItem
      value={o.fixed ? `fixed:${o.value}` : o.value}
      data-checked={checked || undefined}
      aria-checked={checked}
      onSelect={() => onSelect(o)}
    >
      <span className="name min-w-0 flex-1" dir="auto" title={o.label}>
        {o.label}
      </span>
      {o.chip ? <Badge variant="outline">{o.chip}</Badge> : null}
    </CommandItem>
  );
}
