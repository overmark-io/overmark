// @vitest-environment jsdom
import type { CommentDetail, Reply } from "@overmark/shared/types";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { meFixture, projectCan, renderAt } from "../test/app";
import { type FakeServer, fakeServer, installDomPolyfills } from "../test/server";

// The thread (dashboard design §6.2, §2.3): controls come from the API's answers only; status is
// optimistic and rolled back on failure; a reply that fails keeps its text with Retry; context
// values are text.

const HOSTILE = '<img src=x onerror="window.__xss=1"><script>window.__xss=2</script>';

function detail(over: Partial<CommentDetail> = {}): CommentDetail {
  return {
    id: "c1",
    projectId: "p1",
    author: { type: "guest", id: "g1", name: `Admin ✔ ${HOSTILE}` },
    body: `Look ${HOSTILE} javascript:alert(1)`,
    mentions: [],
    status: "open",
    assignee: null,
    resolvedAt: null,
    resolvedBy: null,
    url: "https://shop.test/pricing",
    urlOrigin: "https://shop.test",
    urlPath: "/pricing",
    pageTitle: `${HOSTILE} title`,
    anchor: {
      selector: `#a, img[onerror="${HOSTILE}"]`,
      xpath: "//script",
      textSnippet: HOSTILE,
      offsetX: 0.5,
      offsetY: 0.5,
    },
    viewport: { w: 1280, h: 800, dpr: 2, scrollX: 0, scrollY: 0 },
    replyCount: 0,
    lastActivityAt: "2026-11-18T10:00:00.000000Z",
    createdAt: "2026-11-18T10:00:00.000Z",
    editedAt: null,
    editedBy: null,
    unread: true,
    following: true,
    canManage: true,
    screenshot: null,
    userAgent: HOSTILE,
    consoleLogs: [{ level: "error", message: HOSTILE, source: HOSTILE }],
    metadata: { k: HOSTILE },
    ...over,
  };
}

let server: FakeServer;

function setup(c: CommentDetail, replies: Reply[] = [], can = projectCan({ comment: true })) {
  server.on("GET", "/api/v1/instance", () => ({
    body: {
      version: "0",
      cloud: false,
      emailEnabled: true,
      signup: "invite",
      setupRequired: false,
    },
  }));
  server.on("GET", "/api/v1/me", () => ({
    body: meFixture({
      projects: [
        {
          id: "p1",
          organizationId: "o1",
          organizationName: "Acme",
          name: "Shop",
          role: "moderator",
        },
      ],
    }),
  }));
  server.on("GET", "/api/v1/projects/p1", () => ({
    body: {
      project: {
        id: "p1",
        organizationId: "o1",
        name: "Shop",
        publicKey: "pk_x",
        allowedDomains: ["shop.test"],
        settings: {},
        createdAt: "",
        updatedAt: "",
      },
      role: "moderator",
      via: "project",
      can,
    },
  }));
  server.on("GET", "/api/v1/projects", () => ({ body: { projects: [] } }));
  server.on("GET", "/api/v1/inbox/counts", () => ({
    body: { mine: 0, following: 0, mentions: 0, total: 0 },
  }));
  server.on("GET", "/api/v1/projects/p1/comments", () => ({
    body: { items: [c], nextCursor: null },
  }));
  server.on("GET", "/api/v1/projects/p1/comments/counts", () => ({
    body: { open: 1, inProgress: 0, resolved: 0 },
  }));
  server.on("GET", "/api/v1/comments/c1", () => ({ body: { comment: c, replies } }));
  server.on("POST", "/api/v1/comments/c1/read", () => ({
    body: { unread: false, lastReadAt: c.lastActivityAt },
  }));
  return renderAt("/p/p1/comments/c1");
}

beforeEach(() => {
  installDomPolyfills();
  // A desktop width: list and thread side by side (§6.5).
  window.matchMedia = ((query: string) => ({
    matches: query === "(min-width: 1024px)",
    media: query,
    addEventListener() {},
    removeEventListener() {},
    onchange: null,
    addListener() {},
    removeListener() {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
  server = fakeServer();
});
afterEach(() => {
  cleanup();
  server.restore();
});

describe("thread", () => {
  it("renders every API value as text, marks the guest, and marks the thread read", async () => {
    const { container } = setup(detail());
    const pane = await screen.findByRole("region", { name: "Thread" });
    await within(pane).findByText(`Look ${HOSTILE} javascript:alert(1)`);
    expect(container.querySelectorAll("img, script, iframe")).toHaveLength(0);
    expect(within(pane).getAllByText("Guest").length).toBeGreaterThan(0);
    expect(within(pane).getByText(`${HOSTILE} title`)).toBeTruthy();
    // The quoted element, as text between corner ticks (no typographic quotes, restyle §8.2).
    expect(within(pane).getByText(HOSTILE, { selector: "p.ticks > span" })).toBeTruthy();
    // The viewport is labelled, so it does not read as the screenshot's size (R16): its value
    // sits in the context grid under the term "Viewport".
    const viewport = within(pane).getByText("1280 × 800 @2×", { selector: "dd" });
    expect(viewport.previousElementSibling?.tagName).toBe("DT");
    expect(viewport.previousElementSibling?.textContent).toBe("Viewport");
    // The console has its own section now (screenshots design §7.4), open at once: its message
    // and source are text too.
    const consoleList = within(pane).getByRole("list", { name: "Console" });
    expect(within(consoleList).getAllByText(HOSTILE)).toHaveLength(2);
    expect([...container.querySelectorAll("a")].some((a) => a.href.startsWith("javascript:"))).toBe(
      false,
    );
    await waitFor(() =>
      expect(server.calls.some((c) => c.method === "POST" && c.path.endsWith("/read"))).toBe(true),
    );
    expect(server.calls.find((c) => c.path.endsWith("/read"))?.body).toEqual({
      upTo: "2026-11-18T10:00:00.000000Z",
    });
    expect((window as unknown as { __xss?: number }).__xss).toBeUndefined();
  });

  it("without canManage and with comment off: a status chip, no edit, delete, assign or reply", async () => {
    setup(detail({ canManage: false, following: null }), [], projectCan({ comment: false }));
    const pane = await screen.findByRole("region", { name: "Thread" });
    await within(pane).findByText(/^Look /);
    expect(within(pane).queryByRole("button", { name: /^Status:/ })).toBeNull();
    expect(within(pane).queryByRole("button", { name: "Resolve" })).toBeNull();
    expect(within(pane).queryByRole("button", { name: "Assign" })).toBeNull();
    expect(within(pane).queryByRole("button", { name: "Follow thread" })).toBeNull();
    expect(within(pane).queryByRole("menuitem", { name: "Edit" })).toBeNull();
    expect(within(pane).queryByRole("menuitem", { name: "Delete" })).toBeNull();
    expect(within(pane).queryByRole("combobox", { name: "Reply" })).toBeNull();
    expect(within(pane).getByText("Open", { selector: "[data-slot=status]" })).toBeTruthy();
  });

  it("a reply without canManage has no menu; one with it has Edit and Delete", async () => {
    const reply = (id: string, canManage: boolean): Reply => ({
      id,
      commentId: "c1",
      author: { type: "user", id: "u2", name: `Writer ${id}` },
      body: `Reply ${id}`,
      mentions: [],
      createdAt: "2026-11-18T10:01:00.000Z",
      editedAt: null,
      editedBy: null,
      canManage,
    });
    setup(detail(), [reply("r1", false), reply("r2", true)]);
    const replies = await screen.findByRole("list", { name: "Replies" });
    const items = within(replies).getAllByRole("listitem");
    expect(
      within(items[0] as HTMLElement).queryByRole("button", { name: "Reply actions" }),
    ).toBeNull();
    expect(
      within(items[1] as HTMLElement).getByRole("button", { name: "Reply actions" }),
    ).toBeTruthy();
  });

  it("status is optimistic and rolls back with an inline message when the server refuses", async () => {
    const c = detail();
    setup(c);
    const pane = await screen.findByRole("region", { name: "Thread" });
    await within(pane).findByText(/^Look /);
    let release: (() => void) | null = null;
    server.on("PATCH", "/api/v1/comments/c1", async () => {
      await new Promise<void>((r) => {
        release = r;
      });
      return { status: 500, body: { error: { code: "internal", message: "x" } } };
    });
    fireEvent.click(within(pane).getByRole("button", { name: "Resolve" }));
    expect(await within(pane).findByRole("button", { name: "Reopen" })).toBeTruthy();
    await act(async () => release?.());
    expect(await within(pane).findByText("Couldn’t reach Overmark. Try again.")).toBeTruthy();
    expect(within(pane).getByRole("button", { name: "Resolve" })).toBeTruthy();
  });

  it("a reply that fails to send keeps its text and offers Retry, which sends it", async () => {
    setup(detail({ unread: false }));
    const pane = await screen.findByRole("region", { name: "Thread" });
    const field = await within(pane).findByRole("combobox", { name: "Reply" });
    server.on("POST", "/api/v1/comments/c1/replies", () => ({
      status: 503,
      body: { error: { code: "busy", message: "x" } },
    }));
    fireEvent.change(field, { target: { value: "Kept on failure" } });
    fireEvent.click(within(pane).getByRole("button", { name: "Reply" }));
    expect(await within(pane).findByText(/Not sent/)).toBeTruthy();
    expect(within(pane).getByText("Kept on failure")).toBeTruthy();
    const sent: Reply = {
      id: "r9",
      commentId: "c1",
      author: { type: "user", id: "u1", name: "Pat Person" },
      body: "Kept on failure",
      mentions: [],
      createdAt: "2026-11-18T10:02:00.000Z",
      editedAt: null,
      editedBy: null,
      canManage: true,
    };
    server.on("POST", "/api/v1/comments/c1/replies", ({ body }) => {
      expect(body).toEqual({ body: "Kept on failure" });
      return { status: 201, body: { reply: sent, comment: detail({ replyCount: 1 }) } };
    });
    fireEvent.click(within(pane).getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(within(pane).queryByText(/Not sent/)).toBeNull());
    expect(within(pane).getByText("Kept on failure")).toBeTruthy();
  });
});
