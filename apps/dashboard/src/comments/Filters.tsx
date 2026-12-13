import type { CommentCounts, Person } from "@overmark/shared/types";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { ChevronDown, ListFilter, Search, X } from "lucide-react";
import { type ReactNode, type Ref, useEffect, useRef, useState } from "react";
import { Button } from "#components/ui/button";
import { Input } from "#components/ui/input";
import { Sheet, SheetContent, SheetFooter, SheetHeader, SheetTitle } from "#components/ui/sheet";
import { ToggleGroup, ToggleGroupItem } from "#components/ui/toggle-group";
import { PHONE, useMedia } from "#lib/media";
import { cn } from "#lib/utils";
import { peopleQuery, personQuery } from "../api/queries/comments";
import { useSignedInMe } from "../api/queries/me";
import { type CommentsSearch, DEFAULT_STATUS, hasFilters, validPage } from "../lib/search";
import { PersonPicker, type PickerOption } from "./Picker";
import { usePeople } from "./use-people";

// The list's counts and filters: the status segments, then the search field across the list, then
// Page, Assignee and Author as 28 px controls in one row, nothing hidden in a popover. Every
// filter lives in the URL; the search field updates it 300 ms after typing settles, the page
// field on Enter or blur. On phones the page and person filters move into a bottom sheet behind
// one "Filters" button; search stays in reach.

type Patch = Partial<Record<keyof CommentsSearch, string | undefined>>;

export function useSetSearch(projectId: string) {
  const navigate = useNavigate();
  return (patch: Patch) =>
    void navigate({
      to: "/p/$projectId/comments",
      params: { projectId },
      search: (prev: CommentsSearch) => {
        const next: Record<string, string | undefined> = { ...prev, ...patch };
        if (next.status === DEFAULT_STATUS) delete next.status;
        for (const k of Object.keys(next)) if (!next[k]) delete next[k];
        return next as CommentsSearch;
      },
      replace: true,
    });
}

const ALL = "open,in_progress,resolved";

const SEGMENTS = [
  { status: "open", label: "Open", count: (c: CommentCounts) => c.open },
  { status: "in_progress", label: "In progress", count: (c: CommentCounts) => c.inProgress },
  { status: "resolved", label: "Resolved", count: (c: CommentCounts) => c.resolved },
  { status: ALL, label: "All", count: (c: CommentCounts) => c.open + c.inProgress + c.resolved },
] as const;

/**
 * The status segments (ToggleGroup, `type="multiple"`: a group of toggle buttons with
 * `aria-pressed`). A press shows that status alone; the counts are the whole project's and hide
 * when the control is too narrow for them, so the four segments always fit (N5, code S11).
 */
export function CountsBar({
  counts,
  status,
  onStatus,
}: {
  counts: CommentCounts | undefined;
  status: string;
  onStatus: (status: string) => void;
}) {
  const n = (v: number | undefined) => (v === undefined ? "–" : v.toLocaleString());
  const pressed = SEGMENTS.filter((s) =>
    s.status === ALL ? status === ALL : status !== ALL && status.split(",").includes(s.status),
  ).map((s) => s.status);
  return (
    <ToggleGroup
      type="multiple"
      value={pressed}
      onValueChange={() => {}}
      aria-label="Status (counts are for the whole project)"
    >
      {SEGMENTS.map((s) => {
        const count = n(counts ? s.count(counts) : undefined);
        return (
          <ToggleGroupItem
            key={s.status}
            value={s.status}
            className="gap-1 px-1"
            aria-label={`${s.label}, ${count} comments`}
            onClick={() => onStatus(s.status)}
          >
            <span className="truncate">{s.label}</span>
            <span
              // Counts hide when the four segments would not fit with them (N5, code S11).
              className="text-meta font-normal text-muted-foreground tabular-nums @max-[320.98px]/segments:hidden"
              aria-hidden="true"
            >
              {count}
            </span>
          </ToggleGroupItem>
        );
      })}
    </ToggleGroup>
  );
}

export function SearchField({
  value,
  onChange,
  inputRef,
  className,
}: {
  value: string | undefined;
  onChange: (q: string | undefined) => void;
  inputRef?: Ref<HTMLInputElement>;
  className?: string;
}) {
  const [text, setText] = useState(value ?? "");
  const last = useRef(value ?? "");
  useEffect(() => {
    if ((value ?? "") !== last.current) {
      last.current = value ?? "";
      setText(value ?? "");
    }
  }, [value]);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  useEffect(() => {
    const t = setTimeout(() => {
      const q = text.trim();
      const next = q.length >= 2 ? q.slice(0, 100) : undefined;
      if ((next ?? "") !== last.current) {
        last.current = next ?? "";
        onChangeRef.current(next);
      }
    }, 300);
    return () => clearTimeout(t);
  }, [text]);
  return (
    <div className={cn("relative min-w-0 flex-1 basis-[200px]", className)}>
      <Search
        size={16}
        strokeWidth={1.5}
        aria-hidden="true"
        className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-faint"
      />
      <Input
        ref={inputRef}
        type="search"
        className="pl-8"
        placeholder="Search comments"
        aria-label="Search comments"
        value={text}
        maxLength={100}
        onChange={(e) => setText(e.target.value)}
      />
    </div>
  );
}

function PageField({
  value,
  onChange,
  className,
}: {
  value: string | undefined;
  onChange: (page: string | undefined) => void;
  className?: string;
}) {
  const [text, setText] = useState(value ?? "");
  const [invalid, setInvalid] = useState(false);
  useEffect(() => setText(value ?? ""), [value]);
  const apply = () => {
    const v = text.trim();
    if (v === "") {
      setInvalid(false);
      if (value) onChange(undefined);
      return;
    }
    const page = v.startsWith("/") || /^https?:\/\//i.test(v) ? v : `/${v}`;
    if (!validPage(page)) {
      setInvalid(true);
      return;
    }
    setInvalid(false);
    setText(page);
    if (page !== value) onChange(page);
  };
  return (
    <Input
      type="text"
      // Mono only on the typed value; the placeholder reads as a hint, not a filter (S14).
      className={cn(
        "min-w-0 flex-1 basis-[120px] not-placeholder-shown:font-mono not-placeholder-shown:text-code fine:h-7",
        className,
      )}
      placeholder="Page, e.g. /pricing"
      aria-label="Page"
      title="A page path, matched on every site of the project"
      aria-invalid={invalid || undefined}
      value={text}
      maxLength={2048}
      spellCheck={false}
      autoComplete="off"
      onChange={(e) => setText(e.target.value)}
      onBlur={apply}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          apply();
        }
      }}
    />
  );
}

function PersonFilter({
  projectId,
  label,
  value,
  type,
  fixed,
  onChange,
  valueLabel,
  className,
}: {
  projectId: string;
  label: "Assignee" | "Author";
  value: string | undefined;
  type: "user" | "all";
  fixed: PickerOption[];
  onChange: (value: string | undefined, option: PickerOption) => void;
  valueLabel: string;
  className?: string;
}) {
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(false);
  const { people, loading } = usePeople(projectId, type, q, open);
  const options: PickerOption[] = [
    ...fixed,
    ...people.map((p) => ({
      value: label === "Author" ? `${p.type}:${p.id}` : p.id,
      label: p.name,
      chip: p.type === "guest" ? "Guest" : null,
    })),
  ];
  return (
    <PersonPicker
      label={label}
      value={value ?? ""}
      options={options}
      loading={loading}
      onQuery={setQ}
      onOpenChange={setOpen}
      onChoose={(o) => onChange(o.value || undefined, o)}
    >
      <Button
        variant="secondary"
        size="sm"
        aria-label={`${label}: ${valueLabel}`}
        className={cn(
          "max-w-full flex-none justify-between gap-1 pr-1.5 coarse:h-11",
          value && "bg-brand-soft text-brand shadow-none hover:not-aria-disabled:bg-brand-soft",
          className,
        )}
      >
        {/* "Assignee" alone while it is anyone (subtraction list). */}
        {value ? (
          <>
            <span className="font-normal">{label}</span>
            <span className="name min-w-0 max-w-[120px]" dir="auto" title={valueLabel}>
              {valueLabel}
            </span>
          </>
        ) : (
          <span>{label}</span>
        )}
        <ChevronDown
          aria-hidden="true"
          strokeWidth={1.5}
          className={value ? "text-current" : "text-faint"}
        />
      </Button>
    </PersonPicker>
  );
}

/** `user:<id>` / `guest:<id>` of a person filter value, or null for the fixed choices. */
function personRef(value: string | undefined, kind: "assignee" | "author"): string | null {
  if (!value || value === "me" || value === "none") return null;
  if (kind === "assignee") return `user:${value}`;
  return value.startsWith("user:") || value.startsWith("guest:") ? value : null;
}

/**
 * The display name of a person filter value (review M3): the first 20 people when they hold it,
 * else a lookup by id on the same people route. Choosing a person seeds the lookup, so the name
 * shows at once; a reload asks the server once.
 */
function usePersonLabel(
  projectId: string,
  value: string | undefined,
  kind: "assignee" | "author",
  fromRows: string | null,
) {
  const uid = useSignedInMe().user.id;
  const ref = personRef(value, kind);
  const people = useQuery({
    ...peopleQuery(uid, projectId, "", "all", 20),
    enabled: Boolean(ref),
  });
  const id = ref ? ref.slice(ref.indexOf(":") + 1) : null;
  const listed = people.data?.find((p) => p.id === id && ref?.startsWith(`${p.type}:`));
  const one = useQuery({
    ...personQuery(uid, projectId, ref ?? ""),
    enabled: Boolean(uid && ref && people.isFetched && !listed),
  });
  if (!value) return "Anyone";
  if (value === "me") return "Me";
  if (value === "none") return "Unassigned";
  if (kind === "author" && value.startsWith("api_key:")) return "API key";
  if (listed) return listed.name;
  if (one.data) return one.data.name;
  // Not listable for this caller (a public guest, or someone since removed): the name the
  // loaded rows carry for that author or assignee.
  if (fromRows) return fromRows;
  return one.isPending || people.isPending ? "…" : "Someone";
}

/** Puts a chosen person into the lookup cache, so its chip names them before any request. */
function useSeedPerson(projectId: string) {
  const qc = useQueryClient();
  const uid = useSignedInMe().user.id;
  return (ref: string | null, option: PickerOption) => {
    if (!ref || option.fixed) return;
    const at = ref.indexOf(":");
    const person: Person = {
      type: ref.startsWith("guest:") ? "guest" : "user",
      id: ref.slice(at + 1),
      name: option.label,
      staff: false,
    };
    qc.setQueryData(personQuery(uid, projectId, ref).queryKey, person);
  };
}

export function FilterBar({
  projectId,
  search,
  searchRef,
  rowNames,
}: {
  projectId: string;
  search: CommentsSearch;
  searchRef?: Ref<HTMLInputElement>;
  /** Names of the filtered author and assignee as the loaded rows carry them. */
  rowNames?: { author: string | null; assignee: string | null };
}) {
  const set = useSetSearch(projectId);
  const seed = useSeedPerson(projectId);
  const phone = useMedia(PHONE);
  const [sheet, setSheet] = useState(false);
  const assigneeLabel = usePersonLabel(
    projectId,
    search.assignee,
    "assignee",
    rowNames?.assignee ?? null,
  );
  const authorLabel = usePersonLabel(projectId, search.author, "author", rowNames?.author ?? null);
  const chips: { key: keyof CommentsSearch; text: string }[] = [];
  if (search.q) chips.push({ key: "q", text: `“${search.q}”` });
  if (search.page) chips.push({ key: "page", text: `Page ${search.page}` });
  if (search.assignee) chips.push({ key: "assignee", text: `Assignee: ${assigneeLabel}` });
  if (search.author) chips.push({ key: "author", text: `Author: ${authorLabel}` });
  const narrowCount = [search.page, search.assignee, search.author].filter(Boolean).length;

  const controls = (stacked: boolean): ReactNode => (
    <>
      <PageField
        value={search.page}
        onChange={(page) => set({ page })}
        className={stacked ? "basis-auto fine:h-8" : undefined}
      />
      <PersonFilter
        projectId={projectId}
        label="Assignee"
        type="user"
        value={search.assignee}
        valueLabel={assigneeLabel}
        className={stacked ? "h-8 w-full" : undefined}
        fixed={[
          { value: "", label: "Anyone", fixed: true },
          { value: "me", label: "Me", fixed: true },
          { value: "none", label: "Unassigned", fixed: true },
        ]}
        onChange={(assignee, o) => {
          seed(personRef(assignee, "assignee"), o);
          set({ assignee });
        }}
      />
      <PersonFilter
        projectId={projectId}
        label="Author"
        type="all"
        value={search.author}
        valueLabel={authorLabel}
        className={stacked ? "h-8 w-full" : undefined}
        fixed={[
          { value: "", label: "Anyone", fixed: true },
          { value: "me", label: "Me", fixed: true },
        ]}
        onChange={(author, o) => {
          seed(personRef(author, "author"), o);
          set({ author });
        }}
      />
    </>
  );

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-2">
        <SearchField value={search.q} onChange={(q) => set({ q })} inputRef={searchRef} />
        {phone ? (
          <>
            <Button variant="secondary" onClick={() => setSheet(true)} aria-haspopup="dialog">
              <ListFilter strokeWidth={1.5} aria-hidden="true" />
              Filters
              {narrowCount ? (
                <span className="text-muted-foreground tabular-nums">{narrowCount}</span>
              ) : null}
            </Button>
            <Sheet open={sheet} onOpenChange={setSheet}>
              <SheetContent side="bottom" aria-describedby={undefined} className="gap-0">
                <SheetHeader className="pr-14">
                  <SheetTitle>Filters</SheetTitle>
                </SheetHeader>
                <div className="flex flex-col gap-3 px-4 pb-2">{controls(true)}</div>
                <SheetFooter>
                  <Button onClick={() => setSheet(false)}>Done</Button>
                </SheetFooter>
              </SheetContent>
            </Sheet>
          </>
        ) : null}
      </div>
      {phone ? null : <div className="flex min-w-0 items-center gap-1.5">{controls(false)}</div>}
      {hasFilters(search) ? (
        <ul
          className="flex list-none flex-wrap items-center gap-1.5 p-0"
          aria-label="Active filters"
        >
          {chips.map((c) => (
            <li key={c.key}>
              <span className="inline-flex h-6 max-w-full items-center gap-0.5 rounded-sm bg-muted pr-0.5 pl-2 text-meta font-medium text-foreground">
                <span className="name max-w-[240px]" dir="auto" title={c.text}>
                  {c.text}
                </span>
                <button
                  type="button"
                  className="relative inline-flex size-5 items-center justify-center rounded-sm outline-hidden transition-[background-color] duration-[120ms] before:absolute before:-inset-2.5 before:content-[''] hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring coarse:before:-inset-3"
                  aria-label={`Remove filter ${c.text}`}
                  onClick={() => set({ [c.key]: undefined })}
                >
                  <X size={14} strokeWidth={1.5} aria-hidden="true" />
                </button>
              </span>
            </li>
          ))}
          {/* A single chip's × already clears it (subtraction list). */}
          {chips.length > 1 ? (
            <li className="ml-1">
              <Button
                variant="link"
                className="text-meta"
                onClick={() =>
                  set({ q: undefined, page: undefined, assignee: undefined, author: undefined })
                }
              >
                Clear filters
              </Button>
            </li>
          ) : null}
        </ul>
      ) : null}
    </div>
  );
}
