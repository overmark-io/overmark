// @vitest-environment jsdom
import { cleanup, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { screenKey } from "./shell/RootLayout";
import { INSTANCE, meFixture, projectCan, renderAt } from "./test/app";
import { type FakeServer, fakeServer, installDomPolyfills } from "./test/server";

// Review M5: the comments and inbox routes replace a search with bad values or unknown keys by
// the parsed one before anything loads, so nothing raw reaches the API. Review H2: list and
// thread routes of one screen share the announcer's screen key.

beforeAll(installDomPolyfills);

let server: FakeServer;
let queries: string[];
beforeEach(() => {
  queries = [];
  server = fakeServer();
  server.on("GET", "/api/v1/instance", () => ({ body: INSTANCE }));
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
  server.on("GET", "/api/v1/inbox/counts", () => ({
    body: { mine: 0, following: 0, mentions: 0, total: 0 },
  }));
  server.on("GET", "/api/v1/projects", () => ({ body: { projects: [] } }));
  server.on("GET", "/api/v1/projects/p1", () => ({
    body: {
      project: {
        id: "p1",
        organizationId: "o1",
        name: "Shop",
        publicKey: "pk_0123456789abcdefABCD",
        allowedDomains: [],
        settings: {
          triggers: {
            hotkey: { enabled: true, combo: "Alt+Shift+O" },
            inviteLink: true,
            storedSession: true,
            element: true,
            floatingButton: false,
            jsApi: true,
          },
          access: { whoCanComment: "invited", captcha: false },
          reporterVisibility: null,
        },
        createdAt: "2026-11-18T00:00:00.000Z",
        updatedAt: "2026-11-18T00:00:00.000Z",
      },
      role: "moderator",
      via: "project",
      can: projectCan({ comment: true }),
    },
  }));
  server.on("GET", "/api/v1/projects/p1/comments/counts", () => ({
    body: { open: 0, inProgress: 0, resolved: 0 },
  }));
  server.on("GET", "/api/v1/projects/p1/comments", ({ url }) => {
    queries.push(url.search);
    return { body: { items: [], nextCursor: null } };
  });
  server.on("GET", "/api/v1/inbox", ({ url }) => {
    queries.push(url.search);
    return { body: { items: [], nextCursor: null } };
  });
});
afterEach(() => {
  cleanup();
  server.restore();
});

describe("search params on the comments and inbox routes (§2.2)", () => {
  it.each([
    ["/p/p1/comments?status=bogus", "/p/p1/comments", {}],
    ["/p/p1/comments?assignee=%3Cscript%3E&foo=bar", "/p/p1/comments", {}],
    ["/p/p1/comments?author=nobody&status=resolved", "/p/p1/comments", { status: "resolved" }],
    ["/p/p1/comments?page=javascript:alert(1)", "/p/p1/comments", {}],
    ["/inbox?list=bogus&unread=7", "/inbox", {}],
    ["/inbox?list=mentions&x=1", "/inbox", { list: "mentions" }],
  ])("%s → %s", async (from, path, search) => {
    const { router } = renderAt(from);
    await waitFor(() => expect(queries.length).toBeGreaterThan(0));
    expect(router.state.location.pathname).toBe(path);
    expect(router.state.location.search).toEqual(search);
    for (const q of queries)
      expect(q).not.toMatch(/bogus|script|nobody|javascript|foo|x=1|unread=7/);
  });
});

describe("the announcer's screen key (review H2)", () => {
  const leaf = (screen: string | undefined, params: Record<string, string>) => ({
    pathname: "",
    staticData: screen ? { screen } : {},
    params,
  });
  it("list and thread of one project are one screen; other projects and routes are not", () => {
    const list = screenKey(leaf("comments", { projectId: "p1" }), "/p/p1/comments");
    const thread = screenKey(
      leaf("comments", { projectId: "p1", commentId: "c1" }),
      "/p/p1/comments/c1",
    );
    expect(thread).toBe(list);
    expect(screenKey(leaf("comments", { projectId: "p2" }), "/p/p2/comments")).not.toBe(list);
    expect(screenKey(leaf("inbox", {}), "/inbox")).toBe(
      screenKey(leaf("inbox", { commentId: "c" }), "/inbox/c"),
    );
    expect(screenKey(leaf(undefined, {}), "/account")).not.toBe(
      screenKey(leaf(undefined, {}), "/account/sessions"),
    );
  });
});
