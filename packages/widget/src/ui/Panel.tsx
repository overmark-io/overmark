import type { Comment, InboxList } from "@overmark/shared";
import { useEffect, useLayoutEffect, useRef } from "preact/hooks";
import { type LocalComment, setUi } from "../app/state";
import { useStore } from "../core/store";
import * as S from "../core/strings";
import { versionOf } from "../core/url";
import { groups } from "../threads/page";
import { Author, Glyph, plainBody, Time } from "./Body";
import { useApp } from "./context";
import { IconAlert, IconClose, IconComment, IconExternal } from "./icons";
import { onEscape, roveIndex, usePart } from "./part";

// The panel (widget design §8, §10.4): two tabs, "This page" and "Inbox". Rows are buttons;
// ↓ ↑ move between them. Loading shows three skeleton rows, never a spinner.

function Switch({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange(on: boolean): void;
}) {
  return (
    <label class="switch">
      <input
        type="checkbox"
        role="switch"
        aria-checked={checked}
        checked={checked}
        onChange={(e) => onChange(e.currentTarget.checked)}
      />
      <span class="switch-track" aria-hidden="true" />
      {label}
    </label>
  );
}

/** A count after a tab's label: "99+" from 100, read as "<n> unread". */
function Count({ n }: { n: number | undefined }) {
  if (!n) return null;
  return (
    <span class="tab-count">
      {n >= 100 ? "99+" : n}
      <span class="sr-only"> {S.unread}</span>
    </span>
  );
}

/** Tabs with ← → Home End (§10.6), roving tab stop; `cls` is `tab` or `segment`. */
function Tabs<T extends string>({
  label,
  cls,
  value,
  items,
  panel,
  onChange,
}: {
  label: string;
  cls: string;
  value: T;
  items: [T, string, number | undefined][];
  panel: string;
  onChange(v: T): void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  // From the focused tab, not from `value`: two quick keys arrive before the next render.
  const onKeyDown = (e: KeyboardEvent) => {
    const tabs = Array.from(ref.current?.querySelectorAll<HTMLElement>("[role=tab]") ?? []);
    const to = roveIndex(e.key, tabs.indexOf(e.target as HTMLElement), tabs.length);
    if (to === undefined) return;
    e.preventDefault();
    const next = items[to];
    if (next) onChange(next[0]);
    tabs[to]?.focus();
  };
  return (
    <div class={`${cls}s`} role="tablist" aria-label={label} ref={ref} onKeyDown={onKeyDown}>
      {items.map(([v, text, count]) => (
        <button
          key={v}
          type="button"
          role="tab"
          id={`om-${cls}-${v}`}
          class={cls}
          aria-selected={v === value}
          aria-controls={panel}
          tabIndex={v === value ? 0 : -1}
          onClick={() => onChange(v)}
        >
          {text}
          <Count n={count} />
        </button>
      ))}
    </div>
  );
}

function Skeleton() {
  return (
    <div class="lists" aria-hidden="true">
      {[0, 1, 2].map((i) => (
        <div key={i} class="row static">
          <span class="sk sk-glyph" />
          <span class="sk-lines">
            <span class="sk sk-line short" />
            <span class="sk sk-line" />
          </span>
        </div>
      ))}
    </div>
  );
}

export function ErrorState({ text, onRetry }: { text: string; onRetry(): void }) {
  return (
    <div class="list-error" role="alert">
      <p>{text}</p>
      <button type="button" class="btn small secondary" onClick={onRetry}>
        {S.tryAgain}
      </button>
    </div>
  );
}

/** ↓ ↑ between the rows of a list (rows are also in the tab order). */
const onListKey = (e: KeyboardEvent) => {
  if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
  const list = (e.currentTarget as HTMLElement).querySelectorAll<HTMLElement>(".row");
  const rows = Array.from(list);
  const root = (e.currentTarget as HTMLElement).getRootNode() as ShadowRoot;
  const i = rows.indexOf(root.activeElement as HTMLElement);
  if (i < 0) return;
  e.preventDefault();
  const next = rows[Math.min(rows.length - 1, Math.max(0, i + (e.key === "ArrowDown" ? 1 : -1)))];
  next?.focus();
  next?.scrollIntoView({ block: "nearest" });
};

export function Row({
  c,
  n,
  otherPage,
  href,
  version,
  onOpen,
}: {
  c: Comment;
  n: number | null;
  otherPage?: boolean;
  href?: string | null;
  version?: string;
  onOpen(): void;
}) {
  const where = c.pageTitle ?? c.urlPath;
  const status = S.status[c.status] ?? c.status;
  // One unread treatment (restyle design §3.1): the dot, and the body in the ink at 600.
  const cls = `row${c.unread ? " is-unread" : ""}`;
  const content = (
    <>
      <Glyph n={n} status={c.status} />
      <span class="row-main">
        <span class="row-head">
          {c.unread && (
            <span class="unread-dot">
              <span class="sr-only">{S.unread}</span>
            </span>
          )}
          <Author who={c.author} />
          <Time iso={c.lastActivityAt} />
        </span>
        <span class="row-body user-text" dir="auto">
          {plainBody(c.body, c.mentions)}
        </span>
        <span class="row-meta">
          <span class={`status-word s-${c.status}`}>{status}</span>
          {c.replyCount > 0 && <span>{S.replies(c.replyCount)}</span>}
          {otherPage !== undefined && (
            <span class="where truncate user-text" dir="auto">
              {where}
            </span>
          )}
          {version && <span class="where truncate code">{version}</span>}
          {otherPage && <IconExternal />}
        </span>
      </span>
    </>
  );
  // Another page: a real link (checked and re-based, §8.3); nothing when the URL is not http(s).
  if (otherPage) {
    if (!href) return <div class={`${cls} static`}>{content}</div>;
    return (
      <a
        class={cls}
        href={href}
        onClick={(e) => {
          if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
          e.preventDefault();
          onOpen();
        }}
      >
        {content}
        <span class="sr-only">{S.otherPage}</span>
      </a>
    );
  }
  return (
    <button type="button" class={cls} onClick={onOpen}>
      {content}
    </button>
  );
}

/** A new comment being sent, or "Not sent" with Retry and Discard (§7.3). */
function LocalRow({ l }: { l: LocalComment }) {
  const part = usePart();
  const failed = l.state === "failed";
  return (
    <div
      class={`row static local${failed ? " failed" : ""}`}
      data-local={l.id}
      aria-busy={!failed || undefined}
    >
      <span class={`glyph ${failed ? "s-failed" : "s-pending"}`} aria-hidden="true">
        {failed ? "!" : ""}
      </span>
      <span class="row-main">
        <span class="row-head">
          <span class="author">
            <span class="name">{S.yourComment}</span>
          </span>
          {!failed && <span class="time">{S.sending}</span>}
        </span>
        <span class="row-body user-text" dir="auto">
          {l.body}
        </span>
        {failed && (
          <span class="not-sent" role="alert">
            <IconAlert />
            <span>
              {S.notSent}
              {l.error ? ` · ${l.error}` : ""}
            </span>
            <button type="button" class="btn small quiet" onClick={() => part.retryLocal(l.id)}>
              {S.retry}
            </button>
            <button type="button" class="btn small" onClick={() => part.discardLocal(l.id)}>
              {S.discard}
            </button>
          </span>
        )}
      </span>
    </div>
  );
}

function PageTab() {
  const app = useApp();
  const part = usePart();
  const local = useStore(app.store, (st) => st.page.local);
  const s = useStore(
    app.store,
    (st) => ({ page: st.page, anchors: st.anchors, ui: st.ui }),
    (a, b) =>
      a.page === b.page && a.anchors === b.anchors && a.ui.showResolved === b.ui.showResolved,
  );
  const can = useStore(app.store, (st) => st.session.can);
  const g = groups(s);
  const num = (id: string) => s.page.order.indexOf(id) + 1 || null;
  const sections: [Comment[], string, string?][] = [
    [g.onPage, S.groupOnPage],
    [g.hidden, S.groupHidden],
    [g.detached, S.groupDetached, S.groupDetachedNote],
    [g.page, S.groupPage],
    [g.other, S.groupOther],
  ];

  const mine = local.length ? (
    <div class="group-rows">
      {local.map((l) => (
        <LocalRow key={l.id} l={l} />
      ))}
    </div>
  ) : null;
  if (s.page.error && !s.page.loaded)
    return (
      <>
        {mine}
        <ErrorState text={s.page.error} onRetry={() => void part.page.load()} />
      </>
    );
  if (!s.page.loaded) return <Skeleton />;
  if (!mine && sections.every(([list]) => list.length === 0)) {
    return (
      <div class="empty">
        <p>{S.emptyPage}</p>
        {can?.comment !== false && (
          <button type="button" class="btn primary" onClick={() => part.startPick()}>
            <IconComment />
            {S.comment}
          </button>
        )}
      </div>
    );
  }
  // Other versions of this page (another query string) show which version; the thread opens
  // docked to the panel and links to that version (§6.1, §8.3).
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: ↓ ↑ between the row buttons inside
    <div class="lists" onKeyDown={onListKey}>
      {mine}
      {s.page.truncated && <p class="group-note">{S.truncated}</p>}
      {sections.map(([list, title, note]) =>
        list.length ? (
          <section class="group" key={title}>
            {/* The explainer folds into the heading (visual review subtraction list): a tooltip
                for the pointer, the same text for screen readers. */}
            <h3 class="group-title" title={note}>
              {title}
              {note && <span class="sr-only">. {note}</span>}
            </h3>
            <div class="group-rows">
              {list.map((c) => (
                <Row
                  key={c.id}
                  c={c}
                  n={num(c.id)}
                  version={c.exactPage === false ? versionOf(c.url) : undefined}
                  onOpen={() => part.openThread(c.id)}
                />
              ))}
            </div>
          </section>
        ) : null,
      )}
    </div>
  );
}

const LISTS: InboxList[] = ["mine", "following", "mentions"];
const LIST_LABEL: Record<InboxList, string> = {
  mine: S.listMine,
  following: S.listFollowing,
  mentions: S.listMentions,
};
const EMPTY: Record<InboxList, string> = {
  mine: S.emptyMine,
  following: S.emptyFollowing,
  mentions: S.emptyMentions,
};

function InboxTab() {
  const app = useApp();
  const part = usePart();
  const list = useStore(app.store, (s) => s.ui.inboxList);
  const inbox = useStore(app.store, (s) => s.inbox);
  const order = useStore(app.store, (s) => s.page.order);
  const state = inbox.lists[list];

  useEffect(() => {
    void part.inbox.loadList(list);
  }, [list]);

  return (
    <div class="inbox">
      <div class="inbox-controls">
        <Tabs
          label={S.inboxLists}
          cls="segment"
          value={list}
          items={LISTS.map((l) => [l, LIST_LABEL[l], inbox.counts?.[l]])}
          panel="om-inbox-list"
          onChange={(l) => setUi(app.store, { inboxList: l })}
        />
        <Switch
          label={S.unreadOnly}
          checked={inbox.unreadOnly}
          onChange={(on) => part.inbox.setUnreadOnly(on)}
        />
      </div>
      <div
        id="om-inbox-list"
        role="tabpanel"
        aria-labelledby={`om-segment-${list}`}
        class="lists"
        onKeyDown={onListKey}
      >
        {state.error && !state.loaded ? (
          <ErrorState text={state.error} onRetry={() => void part.inbox.loadList(list)} />
        ) : !state.loaded ? (
          <Skeleton />
        ) : state.items.length === 0 ? (
          <div class="empty">
            <p>{inbox.unreadOnly ? S.emptyUnread : EMPTY[list]}</p>
          </div>
        ) : (
          <div class="group-rows">
            {state.items.map((c) => {
              const target = part.inbox.targetOf(c);
              return (
                <Row
                  key={c.id}
                  c={c}
                  n={order.indexOf(c.id) + 1 || null}
                  otherPage={!target.here}
                  href={target.here ? undefined : target.href}
                  onOpen={() => {
                    if (target.here) part.openThread(c.id);
                    else if (target.href) part.inbox.jump(c, target.href);
                  }}
                />
              );
            })}
            {state.nextCursor && (
              <button
                type="button"
                class="btn block secondary load-more"
                aria-busy={state.loading || undefined}
                onClick={() => void part.inbox.loadList(list, true)}
              >
                {S.loadMore}
              </button>
            )}
            {state.error && <p class="field-error">{state.error}</p>}
          </div>
        )}
      </div>
    </div>
  );
}

export function Panel() {
  const app = useApp();
  const part = usePart();
  const tab = useStore(app.store, (s) => s.ui.panelTab);
  const showResolved = useStore(app.store, (s) => s.ui.showResolved);
  const total = useStore(app.store, (s) => s.inbox.counts?.total);
  const ref = useRef<HTMLElement>(null);

  // Opening the panel moves focus to the selected tab (§10.6).
  useLayoutEffect(() => {
    ref.current
      ?.querySelector<HTMLElement>('.tab[aria-selected="true"]')
      ?.focus({ preventScroll: true });
  }, []);

  const setTab = (t: "page" | "inbox") => {
    setUi(app.store, { panelTab: t });
    if (t === "inbox") void part.inbox.refreshCounts();
  };
  return (
    <section
      ref={ref}
      class="panel layer surface"
      role="dialog"
      aria-modal="false"
      aria-label={S.panelLabel}
      onKeyDown={onEscape(() => part.closePanel())}
    >
      <span class="grab" aria-hidden="true" />
      <div class="panel-head">
        <Tabs
          label={S.panelLabel}
          cls="tab"
          value={tab}
          items={[
            ["page", S.tabPage, undefined],
            ["inbox", S.tabInbox, total],
          ]}
          panel="om-panel-body"
          onChange={setTab}
        />
        <span class="grow" />
        {tab === "page" && (
          <Switch
            label={S.showResolved}
            checked={showResolved}
            onChange={(on) => setUi(app.store, { showResolved: on })}
          />
        )}
        <button
          type="button"
          class="btn icon-only small"
          aria-label={S.closePanel}
          onClick={() => part.closePanel()}
        >
          <IconClose />
        </button>
      </div>
      <div class="panel-body" id="om-panel-body" role="tabpanel" aria-labelledby={`om-tab-${tab}`}>
        {tab === "page" ? <PageTab /> : <InboxTab />}
      </div>
    </section>
  );
}
