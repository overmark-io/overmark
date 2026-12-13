// @vitest-environment jsdom
/** @jsxImportSource preact */
import type { Comment, Person, Reply } from "@overmark/shared";
import { render } from "preact";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { resolveAnchor } from "./anchor/resolve";
import type { Inbox } from "./inbox/inbox";
import type { People } from "./mentions/people";
import { PinLayer } from "./pins/PinLayer";
import type { Tracker } from "./pins/tracker";
import { installDomPolyfills } from "./test/dom";
import { comment, partDeps } from "./test/part";
import type { ThreadActions } from "./threads/thread";
import { AppContext, type AppContextValue } from "./ui/context";
import { Panel } from "./ui/Panel";
import { PartContext, type PartValue } from "./ui/part";
import { Thread } from "./ui/Thread";

// Widget design §9 with real components: comments, names, page titles, selectors, snippets and
// links containing markup and script are rendered; nothing executes and nothing is parsed as
// HTML. Every API value must end up in a text node or a DOM property.

const EVIL = [
  '<img src=x onerror="window.__xss=1">',
  "<script>window.__xss=2</script>",
  '<svg onload="window.__xss=3"><a href="javascript:window.__xss=4">x</a></svg>',
  '"><iframe srcdoc="<script>parent.__xss=5</script>">',
  "\u202Eevil\u202C",
].join(" ");

const guest = {
  type: "guest" as const,
  id: "g1",
  name: `<b onmouseover="window.__xss=6">Support ✔</b>`,
};
const mentioned: Person = {
  type: "user",
  id: "u2",
  name: '<img src=y onerror="window.__xss=7">',
  staff: true,
};

function hostileComment(over: Partial<Comment> = {}): Comment {
  return comment({
    id: "c-evil",
    author: guest,
    body: `${EVIL} javascript:alert(1) https://ok.test/a?<b>=1 data:text/html,<script>x</script> @[user:u2] @[user:zz]`,
    mentions: [mentioned],
    pageTitle: `${EVIL} title`,
    url: "javascript:window.__xss=8",
    urlPath: `/<script>window.__xss=9</script>`,
    urlOrigin: "https://elsewhere.test",
    exactPage: false,
    assignee: { id: "u3", name: '<img src=z onerror="window.__xss=10">' },
    anchor: {
      selector: '#x, img[onerror="window.__xss=11"]',
      xpath: "//script | //*[@onerror]",
      textSnippet: '<img src=q onerror="window.__xss=12">',
      offsetX: 0.5,
      offsetY: 0.5,
    },
    unread: true,
    ...over,
  });
}

const reply: Reply = {
  id: "r1",
  commentId: "c-evil",
  author: { type: "api_key", id: "k1", name: "<script>window.__xss=13</script>" },
  body: `${EVIL} reply`,
  mentions: [],
  createdAt: "2026-11-16T10:00:00Z",
  editedAt: "2026-11-16T11:00:00Z",
  editedBy: { type: "user", id: "u9", name: '<img onerror="window.__xss=14">' },
  canManage: true,
};

beforeAll(installDomPolyfills);
afterEach(() => {
  document.body.replaceChildren();
});

function mount(node: preact.ComponentChild, over: Partial<Comment> = {}) {
  const t = partDeps({});
  const c = hostileComment(over);
  t.store.set((s) => ({
    page: { ...s.page, threads: new Map([[c.id, c]]), order: [c.id], loaded: true },
    anchors: new Map([[c.id, "attached"]]),
    thread: { ...s.thread, id: c.id, comment: c, replies: [reply], docked: true },
    inbox: {
      ...s.inbox,
      counts: { mine: 1, following: 1, mentions: 1, total: 1 },
      lists: {
        ...s.inbox.lists,
        mine: { items: [c], nextCursor: null, loaded: true, loading: false, error: null },
      },
    },
    ui: { ...s.ui, panelOpen: true, showResolved: true },
  }));
  const tracker = {
    place: vi.fn(),
    point: () => ({ x: 10, y: 10, visible: true }),
    element: () => null,
    has: () => true,
    schedule: vi.fn(),
  } as unknown as Tracker;
  const part = {
    tracker,
    page: { load: vi.fn() },
    thread: { refresh: vi.fn() } as unknown as ThreadActions,
    inbox: {
      loadList: vi.fn(),
      refreshCounts: vi.fn(),
      targetOf: () => ({ here: false, href: null }),
      jump: vi.fn(),
    } as unknown as Inbox,
    people: { search: async () => [mentioned], users: async () => [] } as unknown as People,
    win: window,
    host: document.body,
    follow: vi.fn(),
    draft: () => null,
    setDraft: vi.fn(),
    openThread: vi.fn(),
    closeThread: vi.fn(),
    closePanel: vi.fn(),
    startPick: vi.fn(),
    reducedMotion: () => true,
  } as unknown as PartValue;
  const app = { store: t.store, features: {} } as unknown as AppContextValue;
  const root = document.createElement("div");
  document.body.append(root);
  render(
    <AppContext.Provider value={app}>
      <PartContext.Provider value={part}>{node}</PartContext.Provider>
    </AppContext.Provider>,
    root,
  );
  return root;
}

function assertInert(root: HTMLElement) {
  expect((window as unknown as { __xss?: number }).__xss).toBeUndefined();
  // No element came from the data: only the widget's own tags exist.
  expect(root.querySelectorAll("img, script, iframe, b, object, embed").length).toBe(0);
  expect(root.querySelectorAll("svg [onload], [onerror], [onmouseover], [srcdoc]").length).toBe(0);
  // Every link is http(s), opens in a new tab without referrer or opener.
  for (const a of Array.from(root.querySelectorAll("a"))) {
    expect(a.href).toMatch(/^https?:\/\//);
    expect(a.rel).toContain("noopener");
  }
}

describe("rendering safety with real components", () => {
  it("thread: bodies, names, markers, mentions, edited-by and links stay text", () => {
    const root = mount(<Thread />);
    assertInert(root);
    const text = root.textContent ?? "";
    expect(text).toContain('<img src=x onerror="window.__xss=1">');
    expect(text).toContain("<script>window.__xss=2</script>");
    // The guest is marked as a guest, whatever their name says; API keys are marked "API".
    expect(Array.from(root.querySelectorAll(".chip")).map((c) => c.textContent)).toEqual(
      expect.arrayContaining(["Guest", "API"]),
    );
    // A known mention is a span with the name as text; an unknown token stays literal.
    expect(root.querySelector(".mention")?.textContent).toBe(`@${mentioned.name}`);
    expect(text).toContain("@[user:zz]");
    // Only the https URL became a link; javascript: and data: stayed text.
    const hrefs = Array.from(root.querySelectorAll("a")).map((a) => a.getAttribute("href"));
    // The candidate stops at `<` (§9), so the markup after it stays text.
    expect(hrefs).toEqual(["https://ok.test/a"]);
    expect(text).toContain("javascript:alert(1)");
    // People-written text is direction-isolated.
    for (const el of Array.from(root.querySelectorAll(".body")))
      expect(el.getAttribute("dir")).toBe("auto");
    // The edited-by name is a title (a property), not markup.
    expect(root.querySelector(".edited")?.getAttribute("title")).toContain("<img");
    // The comment's URL is not a safe page link: no version link for javascript: URLs.
    expect(text).not.toContain("Open the version");
  });

  it("panel lists and inbox: titles, paths and names stay text", () => {
    const root = mount(<Panel />);
    assertInert(root);
    expect(root.textContent).toContain("Support ✔");
    expect(root.querySelector(".row .chip")?.textContent).toBe("Guest");
  });

  it("pins: the label is a property with the guest marker", () => {
    const root = mount(<PinLayer />, { exactPage: true });
    assertInert(root);
    const pin = root.querySelector(".pin[data-pin]");
    expect(pin?.getAttribute("aria-label")).toContain("guest");
  });

  it("hostile selectors and XPaths only reach querySelectorAll and evaluate", () => {
    document.body.innerHTML = '<h1 id="x">Hi</h1>';
    const found = resolveAnchor(
      hostileComment().anchor as NonNullable<Comment["anchor"]>,
      document,
    );
    expect(found?.el.id).toBe("x");
    expect((window as unknown as { __xss?: number }).__xss).toBeUndefined();
  });
});
