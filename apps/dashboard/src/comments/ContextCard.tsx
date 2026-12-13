import type { Comment, CommentDetail, MetadataValue } from "@overmark/shared/types";
import { ChevronDown, ExternalLink } from "lucide-react";
import type { ReactNode } from "react";
import { CodeValue } from "#components/code-value";
import { Disclosure } from "#components/disclosure";
import { IconButton } from "#components/icon-button";
import { Time } from "#components/time";
import { Button } from "#components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "#components/ui/dropdown-menu";
import { KeyValue, KeyValueItem } from "#components/ui/key-value";
import { hostOf } from "#lib/open-on-site";
import { describeUserAgent } from "#lib/ua";
import { Name } from "./Body";
import { ConsoleLog } from "./ConsoleLog";
import { ScreenshotFigure } from "./ScreenshotFigure";

// What the comment was left on: the page line ("crumb") above the messages with "Open on site",
// and the context: the quoted element between corner ticks, the screenshot card, a key–value grid
// (Element, Viewport, Browser) and "Element details" as a definition list of code values and the
// metadata; the console has its own section under it. From 1280 px the context sits in the
// thread's right-hand panel, below that at the top of the thread. Every value is text; selectors
// are never evaluated or used to query anything.

const isDetail = (c: Comment | CommentDetail): c is CommentDetail => "consoleLogs" in c;

export interface OpenOnSite {
  /** The comment's own page with the thread fragment. */
  link: string;
  /** The same page on the project's first allowed domain, when that differs. */
  other: { href: string; origin: string } | null;
}

const open = (href: string) => window.open(href, "_blank", "noopener,noreferrer");

/** The page line above the messages: project · page title · path, "Written on", Open on site. */
export function PageLine({
  comment: c,
  project,
  firstOrigin,
  openOnSite,
}: {
  comment: Comment | CommentDetail;
  project: string | null;
  /** The project's first allowed domain as an origin ("Written on …" when it differs). */
  firstOrigin: string | null;
  openOnSite: OpenOnSite | null;
}) {
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1 text-meta text-muted-foreground [&>.part+.part]:before:mr-1.5 [&>.part+.part]:before:text-faint [&>.part+.part]:before:content-['·']">
      {project ? (
        <span className="part name min-w-0 max-w-[16ch] shrink" dir="auto" title={project}>
          {project}
        </span>
      ) : null}
      {c.pageTitle ? (
        <span
          className="part name min-w-0 max-w-full shrink text-foreground"
          dir="auto"
          title={c.pageTitle}
        >
          {c.pageTitle}
        </span>
      ) : null}
      <span className="part name min-w-0 max-w-full shrink font-mono text-code" title={c.urlPath}>
        {c.urlPath}
      </span>
      {firstOrigin && c.urlOrigin !== firstOrigin ? (
        <span className="part">
          Written on <span className="font-mono text-code">{hostOf(c.urlOrigin)}</span>
        </span>
      ) : null}
      {openOnSite ? <OpenOnSiteButton urlOrigin={c.urlOrigin} target={openOnSite} /> : null}
    </div>
  );
}

export function ContextCard({
  comment: c,
  onRemoveScreenshot,
  side,
}: {
  comment: Comment | CommentDetail;
  /** Asks to remove the screenshot; omitted when the reader may not. */
  onRemoveScreenshot?: () => void;
  /**
   * In the right-hand panel: the grid also names the page, author, assignee and time,
   * which the stacked layout leaves to the page line and the message above it.
   */
  side?: boolean;
}) {
  const detail = isDetail(c) ? c : null;
  const logs = detail?.consoleLogs ?? [];
  const meta = Object.entries(detail?.metadata ?? {});
  const browser = detail?.userAgent ? describeUserAgent(detail.userAgent) : null;
  const hasDetails = Boolean(c.anchor || c.viewport || detail?.userAgent || meta.length);
  return (
    <>
      <section aria-label="Context" className="flex min-w-0 flex-col gap-4">
        {/* The quoted element, between corner ticks (§5) that hug it like a dimension mark: as
          wide as its text, up to 65ch (review N5). Three lines at most, cut by height. */}
        {c.anchor?.textSnippet ? (
          <p
            className="ticks m-0 w-fit max-w-[min(65ch,100%)] px-4 py-3 text-read [overflow-wrap:anywhere] [unicode-bidi:isolate]"
            dir="auto"
          >
            <span className="block max-h-[3lh] overflow-hidden">{c.anchor.textSnippet}</span>
          </p>
        ) : null}

        {c.screenshot ? (
          <ScreenshotFigure
            key={c.screenshot.id}
            screenshot={c.screenshot}
            commentId={c.id}
            pageTitle={c.pageTitle}
            urlPath={c.urlPath}
            onRemove={onRemoveScreenshot}
          />
        ) : null}

        {/* Labelled values: under a screenshot's own "1280 × 800 · 15 KB" an unlabelled viewport
          read as the same number twice (review R16). */}
        <KeyValue>
          {side ? (
            <>
              <KeyValueItem label="Page">
                <span className="name block font-mono text-code leading-5" title={c.urlPath}>
                  {c.urlPath}
                </span>
              </KeyValueItem>
              <KeyValueItem label="Author">
                <Name who={c.author} />
              </KeyValueItem>
              <KeyValueItem label="Assignee">
                {c.assignee ? (
                  <span className="name block" dir="auto" title={c.assignee.name}>
                    {c.assignee.name}
                  </span>
                ) : (
                  <span className="text-muted-foreground">No one</span>
                )}
              </KeyValueItem>
              <KeyValueItem label="Created">
                <Time iso={c.createdAt} />
              </KeyValueItem>
            </>
          ) : null}
          <KeyValueItem label="Element">
            {c.anchor ? (
              <span className="name block font-mono text-code leading-5" title={c.anchor.selector}>
                {c.anchor.selector}
              </span>
            ) : (
              <span className="text-muted-foreground">On the whole page</span>
            )}
          </KeyValueItem>
          {c.viewport ? (
            <KeyValueItem label="Viewport" className="tabular-nums">
              {`${c.viewport.w} × ${c.viewport.h} @${c.viewport.dpr}×`}
            </KeyValueItem>
          ) : null}
          {browser ? (
            <KeyValueItem label="Browser">
              <span title={detail?.userAgent ?? undefined}>{browser}</span>
            </KeyValueItem>
          ) : null}
        </KeyValue>

        {hasDetails ? (
          <Disclosure label="Element details" className="-mt-2">
            <ElementDetails comment={c} detail={detail} meta={meta} browser={browser} />
          </Disclosure>
        ) : null}
      </section>
      {logs.length ? <ConsoleLog entries={logs} /> : null}
    </>
  );
}

function OpenOnSiteButton({ urlOrigin, target }: { urlOrigin: string; target: OpenOnSite }) {
  const button = (
    <Button variant="link" onClick={() => open(target.link)} className="text-control font-normal">
      <ExternalLink strokeWidth={1.5} aria-hidden="true" />
      Open on site
    </Button>
  );
  if (!target.other) return <span className="ml-auto inline-flex pl-2">{button}</span>;
  const other = target.other;
  // Two origins apply (C12): the button opens where it was written; the menu offers both.
  return (
    <span className="ml-auto inline-flex items-center gap-0.5 pl-2">
      {button}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <IconButton label="Open on another site" icon={ChevronDown} size="icon-sm" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" aria-label="Open on" aria-labelledby={undefined}>
          <DropdownMenuItem onSelect={() => open(target.link)}>
            Open on {hostOf(urlOrigin)}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => open(other.href)}>
            Open on {hostOf(other.origin)}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </span>
  );
}

function Row({ term, children }: { term: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-meta text-muted-foreground">{term}</dt>
      <dd className="m-0 min-w-0">{children}</dd>
    </>
  );
}

function ElementDetails({
  comment: c,
  detail,
  meta,
  browser,
}: {
  comment: Comment | CommentDetail;
  detail: CommentDetail | null;
  meta: [string, MetadataValue][];
  browser: string | null;
}) {
  return (
    // One column, label above value: it fits the 300 px context panel as well as a phone.
    <dl className="m-0 grid grid-cols-1 gap-y-1 [&>dd]:mb-2">
      {c.anchor ? (
        <>
          <Row term="Selector">
            <CodeValue copyLabel="Copy selector">{c.anchor.selector}</CodeValue>
          </Row>
          <Row term="XPath">
            <CodeValue copyLabel="Copy XPath">{c.anchor.xpath}</CodeValue>
          </Row>
        </>
      ) : null}
      {c.viewport ? (
        <Row term="Viewport">
          <span className="inline-block tabular-nums">
            {c.viewport.w} × {c.viewport.h} at {c.viewport.dpr}×
          </span>
        </Row>
      ) : null}
      {detail?.userAgent ? (
        <Row term="Browser">
          <div className="flex min-w-0 flex-col gap-1.5">
            <span>{browser}</span>
            <CodeValue copyLabel="Copy user agent">{detail.userAgent}</CodeValue>
          </div>
        </Row>
      ) : null}
      {meta.length ? (
        <Row term="Metadata">
          <dl className="m-0 grid grid-cols-1 gap-y-1 pt-1">
            {meta.map(([k, v]) => (
              <div key={k} className="contents">
                <dt className="font-mono text-code text-muted-foreground [overflow-wrap:anywhere]">
                  {k}
                </dt>
                <dd className="m-0 min-w-0">
                  <CodeValue>{v === null ? "null" : String(v)}</CodeValue>
                </dd>
              </div>
            ))}
          </dl>
        </Row>
      ) : null}
    </dl>
  );
}
