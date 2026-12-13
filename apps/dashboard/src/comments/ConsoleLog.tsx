import type { ConsoleEntry } from "@overmark/shared/types";
import { CircleX, Copy, Info, TriangleAlert } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { IconButton } from "#components/icon-button";
import { Badge } from "#components/ui/badge";
import { Button } from "#components/ui/button";
import { ToggleGroup, ToggleGroupItem } from "#components/ui/toggle-group";
import { clockTime, fullDate } from "#lib/time";
import { cn } from "#lib/utils";
import { copyMessage, useCopied } from "../components/use-copied";

// The console the reporter's page logged: its own section under the context, because it is the
// second thing a developer reads. Heading with error and warning count badges and Copy, the All ·
// Errors · Warnings segments, then rows: level badge and time on one line, the message on a muted
// code surface (three lines, "Show more" when longer), the source muted under it. The rows stack
// in every width, so the 300 px context panel and a phone read the same. Long logs start with
// five rows. Every value is text.

type Filter = "all" | "error" | "warn";

const COLLAPSED_ROWS = 5;

const LEVEL = {
  error: { variant: "destructive", icon: CircleX },
  warn: { variant: "warning", icon: TriangleAlert },
  info: { variant: "outline", icon: Info },
  log: { variant: "outline", icon: Info },
  debug: { variant: "outline", icon: Info },
} as const;

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** "Uncaught TypeError (×3)" → the message and 3; the widget collapses repeats this way (§6.3). */
export function splitRepeat(message: string): { text: string; times: number } {
  const m = /^([\s\S]*?) \(×(\d{1,6})\)$/.exec(message);
  return m?.[1] && m[2] ? { text: m[1], times: Number(m[2]) } : { text: message, times: 1 };
}

/** One line per entry: `[level] HH:MM:SS message (source)`. */
export function consoleText(entries: ConsoleEntry[]): string {
  return entries
    .map((e) =>
      [`[${e.level}]`, e.at ? clockTime(e.at) : null, e.message, e.source ? `(${e.source})` : null]
        .filter(Boolean)
        .join(" "),
    )
    .join("\n");
}

export function ConsoleLog({ entries }: { entries: ConsoleEntry[] }) {
  const [filter, setFilter] = useState<Filter>("all");
  const [expanded, setExpanded] = useState(false);
  const errors = entries.filter((e) => e.level === "error").length;
  const warnings = entries.filter((e) => e.level === "warn").length;
  const shown = filter === "all" ? entries : entries.filter((e) => e.level === filter);
  const visible = expanded ? shown : shown.slice(0, COLLAPSED_ROWS);
  const { state, copy } = useCopied(consoleText(shown));
  // The filter only when it can narrow the list: two kinds of entry or more.
  const kinds =
    (errors ? 1 : 0) + (warnings ? 1 : 0) + (entries.length - errors - warnings ? 1 : 0);
  if (!entries.length) return null;
  return (
    // Section and list are named by aria-label (the heading's text), not aria-labelledby: Firefox
    // 159 crashes when `ariaLabelledByElements` of one element is read both from the page and from
    // an isolated script world (Mozilla bug 2090055): Playwright 1.65.1's Firefox in CI (runs
    // 45792740942 and 45912964864), or any Firefox extension that reads it.
    <section aria-label="Console" className="flex min-w-0 flex-col gap-2.5">
      <div className="flex min-h-7 min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1.5">
        <h2 className="m-0 mr-0.5 text-heading text-foreground">Console</h2>
        {errors ? <Badge variant="destructive">{plural(errors, "error", "errors")}</Badge> : null}
        {warnings ? (
          <Badge variant="warning">{plural(warnings, "warning", "warnings")}</Badge>
        ) : null}
        <span className="min-w-0 flex-1" />
        <IconButton
          label="Copy console"
          icon={Copy}
          size="icon-sm"
          className="-mr-1.5"
          onClick={() => void copy()}
        />
        <span className="sr-only" role="status" aria-live="polite">
          {copyMessage(state)}
        </span>
      </div>
      {kinds > 1 ? (
        <ToggleGroup
          type="single"
          aria-label="Show"
          value={filter}
          onValueChange={(v) => {
            if (v) setFilter(v as Filter);
          }}
          className="w-full [container-type:normal]"
        >
          <ToggleGroupItem value="all">All</ToggleGroupItem>
          <ToggleGroupItem value="error" disabled={!errors}>
            Errors
          </ToggleGroupItem>
          <ToggleGroupItem value="warn" disabled={!warnings}>
            Warnings
          </ToggleGroupItem>
        </ToggleGroup>
      ) : null}
      <ol aria-label="Console" className="m-0 flex list-none flex-col gap-3 p-0">
        {visible.map((entry, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: log entries have no id
          <ConsoleRow key={`${filter}-${i}`} entry={entry} />
        ))}
      </ol>
      {shown.length > COLLAPSED_ROWS ? (
        <Button
          variant="ghost"
          size="sm"
          className="-ml-2.5 w-fit text-muted-foreground"
          aria-expanded={expanded}
          onClick={() => setExpanded((x) => !x)}
        >
          {expanded ? "Show fewer" : `Show all ${shown.length}`}
        </Button>
      ) : null}
    </section>
  );
}

function ConsoleRow({ entry }: { entry: ConsoleEntry }) {
  const { variant, icon: Icon } = LEVEL[entry.level];
  const { text, times } = splitRepeat(entry.message);
  return (
    <li className="flex min-w-0 flex-col gap-1">
      <div className="flex min-w-0 items-center gap-2">
        <Badge variant={variant}>
          <Icon strokeWidth={1.5} aria-hidden="true" />
          {entry.level}
        </Badge>
        {entry.at ? (
          <time
            dateTime={entry.at}
            title={fullDate(entry.at)}
            className="font-mono text-code text-muted-foreground tabular-nums"
          >
            {clockTime(entry.at)}
          </time>
        ) : null}
      </div>
      <Message text={text} times={times} />
      {entry.source ? (
        <span
          className="name block font-mono text-code text-muted-foreground"
          title={entry.source}
          dir="ltr"
        >
          {entry.source}
        </span>
      ) : null}
    </li>
  );
}

/**
 * The message on the code surface, three lines until "Show more" (only when it is longer),
 * clamped by height (`max-height: 3lh` on an unpadded inner box).
 */
function Message({ text, times }: { text: string; times: number }) {
  const box = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [long, setLong] = useState(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: measure again when the text changes.
  useLayoutEffect(() => {
    const el = box.current;
    if (!el || open) return;
    const measure = () => setLong(el.scrollHeight > el.clientHeight + 1);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [text, open]);
  return (
    <div className="flex min-w-0 flex-col items-start gap-0.5">
      <div
        dir="ltr"
        className="w-full rounded-md bg-muted px-2.5 py-1.5 font-mono text-code whitespace-pre-wrap text-foreground [overflow-wrap:anywhere]"
      >
        <div ref={box} className={cn("overflow-hidden", !open && "max-h-[3lh]")}>
          {text}
          {times > 1 ? (
            <Badge variant="outline" className="ml-1.5 h-[18px] align-[1px] font-sans">
              ×{times}
            </Badge>
          ) : null}
        </div>
      </div>
      {long || open ? (
        <Button
          variant="link"
          className="text-meta"
          aria-expanded={open}
          onClick={() => setOpen((o) => !o)}
        >
          {open ? "Show less" : "Show more"}
        </Button>
      ) : null}
    </div>
  );
}
