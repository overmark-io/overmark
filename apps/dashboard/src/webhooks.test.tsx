// @vitest-environment jsdom
import type { WebhookDelivery, WebhookEndpoint } from "@overmark/shared/types";
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { endpointStatus, middleTruncate, testResult } from "./project/webhooks/format";
import { ALL_ORG, INSTANCE, meFixture, projectCan, renderAt } from "./test/app";
import { type FakeServer, fakeServer, installDomPolyfills } from "./test/server";

// MCP and webhooks design §4: the Agents (MCP) page and the Integrations tab. What shows follows
// `can.apiKeys` / `can.webhooks`; secrets (API key, webhook secret) live in a dialog's or the
// screen's state only and never reach the query cache.

beforeAll(installDomPolyfills);

let server: FakeServer;
beforeEach(() => {
  server = fakeServer();
  server.on("GET", "/api/v1/instance", () => ({ body: INSTANCE }));
  server.on("GET", "/api/v1/inbox/counts", () => ({
    body: { mine: 0, following: 0, mentions: 0, total: 0 },
  }));
  server.on("GET", "/api/v1/projects", () => ({ body: { projects: [] } }));
});
afterEach(() => {
  cleanup();
  server.restore();
  localStorage.clear();
});

const AT = "2026-11-27T08:00:00.000Z";

const cacheText = (queryClient: {
  getQueryCache(): { getAll(): { state: { data: unknown } }[] };
}) =>
  JSON.stringify(
    queryClient
      .getQueryCache()
      .getAll()
      .map((q) => q.state.data),
  );

describe("Agents (MCP)", () => {
  const orgMe = (can = ALL_ORG) =>
    meFixture({ organizations: [{ id: "o1", name: "Acme", slug: "acme", role: "owner", can }] });

  it("endpoint, snippets with a placeholder, the tool list and a link to API keys", async () => {
    server.on("GET", "/api/v1/me", () => ({ body: orgMe() }));
    renderAt("/o/o1/settings/agents");
    const field = await screen.findByLabelText("MCP endpoint");
    expect((field as HTMLInputElement).value).toBe(`${location.origin}/mcp`);
    expect(screen.getByRole("link", { name: "Agents (MCP)" }).getAttribute("aria-current")).toBe(
      "page",
    );
    expect(screen.getByRole("link", { name: "Manage API keys" }).getAttribute("href")).toBe(
      "/o/o1/settings/api-keys",
    );
    const tabs = screen.getByRole("tablist", { name: "Agent" });
    expect(
      within(tabs)
        .getAllByRole("tab")
        .map((t) => t.textContent),
    ).toEqual(["Claude Code", "Cursor", "VS Code", "Claude Desktop", "Codex"]);
    expect(screen.getByText(/omk_your_key_here/)).toBeTruthy();
    for (const tool of ["list_comments", "get_comment", "reply_to_comment", "assign_comment"]) {
      expect(screen.getByText(tool)).toBeTruthy();
    }
    expect(screen.getByText(/Read-only keys can list and read comments/)).toBeTruthy();
    // Review B2: the admin is told comment text is untrusted and to scope the key.
    expect(screen.getByText(/Comments are written by your site’s visitors/).textContent).toMatch(
      /key limited to the projects it works on/,
    );
  });

  it("a key made here fills the snippets, stays out of the cache and is gone after Done", async () => {
    server.on("GET", "/api/v1/me", () => ({ body: orgMe() }));
    const SECRET = "omk_AGENT_SECRET_KEY_VALUE_0123456789";
    let sent: unknown = null;
    server.on("POST", "/api/v1/organizations/o1/api-keys", ({ body }) => {
      sent = body;
      return {
        status: 201,
        body: {
          apiKey: {
            id: "k1",
            name: "Claude Code",
            start: "omk_AG",
            projectIds: null,
            readOnly: false,
            createdBy: "u1",
            createdAt: AT,
            lastUsedAt: null,
            expiresAt: null,
          },
          key: SECRET,
        },
      };
    });
    const { queryClient } = renderAt("/o/o1/settings/agents");
    await userEvent.click(await screen.findByRole("button", { name: "Create a key for an agent" }));
    const dialog = screen.getByRole("dialog", { name: "Create API key" });
    expect((within(dialog).getByLabelText("Name") as HTMLInputElement).value).toBe("Claude Code");
    await userEvent.click(within(dialog).getByRole("button", { name: "Create key" }));
    const done = await screen.findByRole("dialog", { name: "API key created" });
    expect(sent).toMatchObject({ name: "Claude Code", readOnly: false });
    // The snippets open with the key filled in (Claude Code's tab first).
    expect(within(done).getByText(new RegExp(`Bearer ${SECRET}`))).toBeTruthy();
    expect(cacheText(queryClient)).not.toContain(SECRET);
    await userEvent.click(within(done).getByRole("button", { name: "Done" }));
    await waitFor(() => expect(document.body.innerHTML).not.toContain(SECRET));
  });

  it("follows can.apiKeys: no tab and NoAccess without it", async () => {
    server.on("GET", "/api/v1/me", () => ({
      body: orgMe({ ...ALL_ORG, apiKeys: false }),
    }));
    renderAt("/o/o1/settings/agents");
    expect(await screen.findByText("You don’t have access to this.")).toBeTruthy();
    renderAt("/o/o1/settings/members");
    await screen.findAllByRole("navigation", { name: "Organization settings" });
    expect(screen.queryByRole("link", { name: "Agents (MCP)" })).toBeNull();
  });
});

const PROJECT = {
  id: "p1",
  organizationId: "o1",
  name: "Shop",
  publicKey: "pk_0123456789abcdefABCD",
  allowedDomains: ["shop.example.com"],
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
    capture: { screenshots: true, console: true, maskInputs: true },
  },
  createdAt: AT,
  updatedAt: AT,
};

const endpoint = (over: Partial<WebhookEndpoint> = {}): WebhookEndpoint => ({
  id: "w1",
  projectId: "p1",
  url: "https://hooks.example.com/overmark",
  description: "CI",
  events: ["comment.created", "comment.updated", "reply.created"],
  secretStart: "whsec_abcdef",
  previousSecretExpiresAt: null,
  enabled: true,
  disabledReason: null,
  disabledAt: null,
  consecutiveFailures: 0,
  failingSince: null,
  lastSuccessAt: null,
  createdAt: AT,
  updatedAt: AT,
  ...over,
});

const delivery = (over: Partial<WebhookDelivery> = {}): WebhookDelivery => ({
  id: "d1",
  messageId: "msg_1",
  eventType: "comment.created",
  status: "failed",
  attempts: 8,
  nextAttemptAt: null,
  lastAttemptAt: AT,
  responseStatus: 500,
  responseMs: 42,
  lastError: "status 500",
  isTest: false,
  redeliveryOf: null,
  createdAt: AT,
  deliveredAt: null,
  ...over,
});

function asProjectAdmin(webhooks = true) {
  server.on("GET", "/api/v1/me", () => ({
    body: meFixture({
      projects: [
        { id: "p1", organizationId: "o1", organizationName: "Acme", name: "Shop", role: "admin" },
      ],
    }),
  }));
  server.on("GET", "/api/v1/projects/p1", () => ({
    body: {
      project: PROJECT,
      role: "admin",
      via: "project",
      can: projectCan({ settings: true, share: true, webhooks }),
    },
  }));
}

describe("Integrations: webhooks", () => {
  it("the tab follows can.webhooks; a moderator gets NoAccess", async () => {
    asProjectAdmin(false);
    renderAt("/p/p1/integrations");
    expect(await screen.findByText("You don’t have access to this.")).toBeTruthy();
    const nav = screen.getByRole("navigation", { name: "Project" });
    expect(within(nav).queryByRole("link", { name: "Integrations" })).toBeNull();
    expect(server.calls.some((c) => c.path.endsWith("/webhooks"))).toBe(false);
  });

  it("empty list, then create: defaults checked, URL error on the field, secret shown once", async () => {
    asProjectAdmin();
    const list: WebhookEndpoint[] = [];
    server.on("GET", "/api/v1/projects/p1/webhooks", () => ({ body: { webhooks: list } }));
    const SECRET = "whsec_THE_CLEAR_SECRET_VALUE_abcdefghij";
    let attempt = 0;
    let sent: unknown = null;
    server.on("POST", "/api/v1/projects/p1/webhooks", ({ body }) => {
      sent = body;
      attempt++;
      if (attempt === 1) {
        return {
          status: 400,
          body: {
            error: {
              code: "validation",
              message: "private",
              details: { issues: [{ path: ["url"], message: "private" }], field: "url" },
            },
          },
        };
      }
      const webhook = endpoint();
      list.push(webhook);
      return { status: 201, body: { webhook, secret: SECRET } };
    });
    server.on("POST", "/api/v1/projects/p1/webhooks/w1/test", () => ({
      body: {
        delivery: delivery({
          status: "delivered",
          responseStatus: 200,
          isTest: true,
          eventType: "webhook.test",
        }),
      },
    }));
    const { queryClient } = renderAt("/p/p1/integrations");
    expect(await screen.findByText(/No webhooks\./)).toBeTruthy();
    const nav = screen.getByRole("navigation", { name: "Project" });
    expect(within(nav).getByRole("link", { name: "Integrations" })).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Add endpoint" }));
    const dialog = screen.getByRole("dialog", { name: "Add endpoint" });
    const checked = within(dialog)
      .getAllByRole("checkbox")
      .filter(
        (c) =>
          c.getAttribute("aria-checked") === "true" || c.getAttribute("data-state") === "checked",
      );
    expect(checked).toHaveLength(3);
    // A malformed URL is refused before sending.
    await userEvent.type(within(dialog).getByLabelText("Endpoint URL"), "not a url");
    await userEvent.click(within(dialog).getByRole("button", { name: "Add endpoint" }));
    expect(await within(dialog).findByText(/Enter a full address/)).toBeTruthy();
    expect(attempt).toBe(0);
    // The server's refusal lands on the URL field.
    const url = within(dialog).getByLabelText("Endpoint URL");
    await userEvent.clear(url);
    await userEvent.type(url, "https://10.0.0.1/hook");
    await userEvent.click(within(dialog).getByRole("button", { name: "Add endpoint" }));
    await waitFor(() => expect(url.getAttribute("aria-invalid")).toBe("true"));
    await userEvent.clear(url);
    await userEvent.type(url, "https://hooks.example.com/overmark");
    await userEvent.click(within(dialog).getByRole("button", { name: "Add endpoint" }));
    const done = await screen.findByRole("dialog", { name: "Endpoint added" });
    expect(sent).toEqual({
      url: "https://hooks.example.com/overmark",
      events: ["comment.created", "comment.updated", "reply.created"],
    });
    expect(within(done).getByDisplayValue(SECRET)).toBeTruthy();
    expect(cacheText(queryClient)).not.toContain(SECRET);
    await userEvent.click(within(done).getByRole("button", { name: "Send test event" }));
    expect(await within(done).findByText("Test delivered: 200 in 42 ms")).toBeTruthy();
    await userEvent.click(within(done).getByRole("button", { name: "Done" }));
    await waitFor(() => expect(document.body.innerHTML).not.toContain(SECRET));
    expect(await screen.findByText("Active")).toBeTruthy();
    expect(screen.getByRole("link", { name: "https://hooks.example.com/overmark" })).toBeTruthy();
  });

  it("Add endpoint is disabled at the limit, with the reason", async () => {
    asProjectAdmin();
    const ten = Array.from({ length: 10 }, (_, i) =>
      endpoint({ id: `w${i}`, url: `https://h${i}.example.com/x` }),
    );
    server.on("GET", "/api/v1/projects/p1/webhooks", () => ({ body: { webhooks: ten } }));
    renderAt("/p/p1/integrations");
    const button = await screen.findByRole("button", { name: "Add endpoint" });
    await waitFor(() => expect(button.getAttribute("aria-disabled")).toBe("true"));
    expect(screen.getByText("10 endpoints is the most a project can have.")).toBeTruthy();
  });

  it("detail: failing banner, reveal after confirm, rotate, redeliver, edit events", async () => {
    asProjectAdmin();
    let current = endpoint({
      enabled: false,
      disabledReason: "failing",
      disabledAt: AT,
      failingSince: "2026-11-24T08:00:00.000Z",
    });
    server.on("GET", "/api/v1/projects/p1/webhooks/w1", () => ({ body: { webhook: current } }));
    server.on("GET", "/api/v1/projects/p1/webhooks/w1/deliveries", ({ url }) => ({
      body: {
        items:
          url.searchParams.get("status") === "pending"
            ? []
            : [
                delivery(),
                delivery({
                  id: "d2",
                  status: "delivered",
                  responseStatus: 200,
                  attempts: 1,
                  lastError: null,
                }),
              ],
        nextCursor: null,
      },
    }));
    server.on("GET", "/api/v1/projects/p1/webhooks/w1/deliveries/d1", () => ({
      body: {
        delivery: {
          ...delivery(),
          payload: '{\n  "type": "comment.created"\n}',
          responseExcerpt: "<b>oops</b>",
        },
      },
    }));
    const SECRET = "whsec_REVEALED_SECRET_abcdefghijklmnop";
    server.on("POST", "/api/v1/projects/p1/webhooks/w1/secret", () => ({
      body: { secret: SECRET },
    }));
    const ROTATED = "whsec_ROTATED_SECRET_abcdefghijklmnopq";
    let rotateBody: unknown = null;
    server.on("POST", "/api/v1/projects/p1/webhooks/w1/rotate-secret", ({ body }) => {
      rotateBody = body;
      current = { ...current, secretStart: "whsec_ROTATE", previousSecretExpiresAt: null };
      return { body: { webhook: current, secret: ROTATED } };
    });
    let patched: unknown = null;
    server.on("PATCH", "/api/v1/projects/p1/webhooks/w1", ({ body }) => {
      patched = body;
      current = { ...current, ...(body as Partial<WebhookEndpoint>) };
      if ((body as { enabled?: boolean }).enabled) {
        current = { ...current, disabledReason: null, disabledAt: null, failingSince: null };
      }
      return { body: { webhook: current } };
    });
    let redelivered = false;
    server.on("POST", "/api/v1/projects/p1/webhooks/w1/deliveries/d1/redeliver", () => {
      redelivered = true;
      return {
        status: 201,
        body: {
          delivery: delivery({ id: "d3", status: "pending", attempts: 0, redeliveryOf: "d1" }),
        },
      };
    });
    const { queryClient } = renderAt("/p/p1/integrations/webhooks/w1");
    expect(await screen.findByText(/We stopped sending after 3 days of failures/)).toBeTruthy();
    expect(screen.getByText("Disabled: failing")).toBeTruthy();

    // Reveal asks first, then shows the secret in the screen only.
    await userEvent.click(screen.getByRole("button", { name: "Reveal" }));
    const confirm = screen.getByRole("alertdialog", { name: "Reveal the signing secret?" });
    expect(within(confirm).getByText(/Anyone who sees the secret can forge events/)).toBeTruthy();
    await userEvent.click(within(confirm).getByRole("button", { name: "Reveal secret" }));
    expect(await screen.findByDisplayValue(SECRET)).toBeTruthy();
    expect(cacheText(queryClient)).not.toContain(SECRET);
    await userEvent.click(screen.getByRole("button", { name: "Hide secret" }));
    expect(document.body.innerHTML).not.toContain(SECRET);

    // Rotate with the default grace (24 h), the new secret once.
    await userEvent.click(screen.getByRole("button", { name: "Rotate secret" }));
    const rotate = screen.getByRole("dialog", { name: "Rotate secret" });
    expect(
      (within(rotate).getByLabelText("Old secret stops working") as HTMLSelectElement).value,
    ).toBe("24");
    await userEvent.selectOptions(within(rotate).getByLabelText("Old secret stops working"), "0");
    await userEvent.click(within(rotate).getByRole("button", { name: "Rotate secret" }));
    const rotated = await screen.findByRole("dialog", { name: "Secret rotated" });
    expect(rotateBody).toEqual({ keepPreviousForHours: 0 });
    expect(within(rotated).getByDisplayValue(ROTATED)).toBeTruthy();
    expect(cacheText(queryClient)).not.toContain(ROTATED);
    await userEvent.click(within(rotated).getByRole("button", { name: "Done" }));
    await waitFor(() => expect(document.body.innerHTML).not.toContain(ROTATED));

    // A delivery expands to its payload and response as text; Redeliver waits for "on".
    await userEvent.click(
      await screen.findByRole("button", { name: "Details of comment.created failed" }),
    );
    expect(await screen.findByText(/"type": "comment.created"/)).toBeTruthy();
    expect(screen.getByText("<b>oops</b>")).toBeTruthy();
    const redeliver = screen.getByRole("button", { name: "Redeliver" });
    expect(redeliver.getAttribute("aria-disabled")).toBe("true");
    await userEvent.click(screen.getByRole("switch", { name: "Send events" }));
    await waitFor(() => expect(patched).toEqual({ enabled: true }));
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Redeliver" }).getAttribute("aria-disabled"),
      ).toBeNull(),
    );
    await userEvent.click(screen.getByRole("button", { name: "Redeliver" }));
    await waitFor(() => expect(redelivered).toBe(true));
    expect(screen.queryByText(/We stopped sending/)).toBeNull();

    // Events save on their own with Save changes.
    await userEvent.click(screen.getByRole("checkbox", { name: /Comment deleted/ }));
    await userEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() =>
      expect(patched).toEqual({
        events: ["comment.created", "comment.updated", "comment.deleted", "reply.created"],
      }),
    );

    // The Pending filter asks the server for pending ones.
    await userEvent.click(screen.getByRole("button", { name: "Pending" }));
    expect(await screen.findByText("Nothing waiting to be sent.")).toBeTruthy();
  });

  it("delete asks for the host and goes back to the list", async () => {
    asProjectAdmin();
    server.on("GET", "/api/v1/projects/p1/webhooks/w1", () => ({ body: { webhook: endpoint() } }));
    server.on("GET", "/api/v1/projects/p1/webhooks/w1/deliveries", () => ({
      body: { items: [], nextCursor: null },
    }));
    server.on("GET", "/api/v1/projects/p1/webhooks", () => ({ body: { webhooks: [] } }));
    let deleted = false;
    server.on("DELETE", "/api/v1/projects/p1/webhooks/w1", () => {
      deleted = true;
      return { status: 204 };
    });
    const { router } = renderAt("/p/p1/integrations/webhooks/w1");
    await userEvent.click(await screen.findByRole("button", { name: "Delete webhook" }));
    const confirm = screen.getByRole("alertdialog");
    const go = within(confirm).getByRole("button", { name: "Delete webhook" });
    expect(go.hasAttribute("disabled") || go.getAttribute("aria-disabled") === "true").toBe(true);
    await userEvent.type(within(confirm).getByRole("textbox"), "hooks.example.com");
    await userEvent.click(go);
    await waitFor(() => expect(deleted).toBe(true));
    await waitFor(() => expect(router.state.location.pathname).toBe("/p/p1/integrations"));
  });
});

describe("webhook words", () => {
  it("status chips", () => {
    const now = Date.parse(AT);
    expect(endpointStatus(endpoint(), now)).toEqual({ label: "Active", tone: "success" });
    expect(endpointStatus(endpoint({ failingSince: "2026-11-27T06:00:00.000Z" }), now).label).toBe(
      "Failing since 2 hours ago",
    );
    expect(endpointStatus(endpoint({ enabled: false, disabledReason: "gone" }), now).label).toBe(
      "Disabled: endpoint answered 410",
    );
    expect(endpointStatus(endpoint({ enabled: false, disabledReason: "manual" }), now)).toEqual({
      label: "Disabled",
      tone: "neutral",
    });
  });

  it("test results and middle truncation", () => {
    expect(testResult(delivery({ status: "delivered", responseStatus: 204, responseMs: 7 }))).toBe(
      "Test delivered: 204 in 7 ms",
    );
    expect(
      testResult(delivery({ responseStatus: null, responseMs: null, lastError: "timeout" })),
    ).toBe("Test failed: timeout");
    const long = `https://hooks.example.com/${"a".repeat(100)}/end`;
    const short = middleTruncate(long, 40);
    expect([...short]).toHaveLength(40);
    expect(short.startsWith("https://hooks.example")).toBe(true);
    expect(short.endsWith("/end")).toBe(true);
    expect(middleTruncate("https://x.test/a")).toBe("https://x.test/a");
  });
});
