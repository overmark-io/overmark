import { MCP_READ_TOOLS, MCP_TOOL_NAMES } from "@overmark/shared/mcp";
import { collectErrors, copies, expect, freshMember, recordCopies, signIn, test } from "./fixtures";

// MCP and webhooks design §6.3 `agents.spec`: the Agents (MCP) page in organization settings.
// The endpoint is this origin + /mcp; a key made here fills the snippets and is gone from the
// page once the dialog closes; that key then lists the tools on the instance's MCP endpoint.

/** A raw Streamable HTTP call (2025-11-25, JSON responses): initialize, then tools/list. */
async function listTools(instance: string, key: string): Promise<string[]> {
  const headers = {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
    authorization: `Bearer ${key}`,
  };
  const init = await fetch(`${instance}/mcp`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-11-25",
        capabilities: {},
        clientInfo: { name: "dashboard-e2e", version: "1" },
      },
    }),
  });
  expect(init.status).toBe(200);
  const version = ((await init.json()) as { result: { protocolVersion: string } }).result
    .protocolVersion;
  const list = await fetch(`${instance}/mcp`, {
    method: "POST",
    headers: { ...headers, "mcp-protocol-version": version },
    body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }),
  });
  expect(list.status).toBe(200);
  const body = (await list.json()) as { result: { tools: { name: string }[] } };
  return body.result.tools.map((t) => t.name);
}

test.describe("Agents (MCP) @cross", () => {
  test("endpoint, snippets, a key made for an agent that then lists the tools", async ({
    page,
    state,
  }) => {
    const errors = collectErrors(page);
    await recordCopies(page);
    await signIn(page, state.people.admin, state.password);
    await page.goto(`/o/${state.orgs.demo}/settings`);
    const nav = page.getByRole("navigation", { name: "Organization settings" });
    await nav.getByRole("link", { name: "Agents (MCP)" }).click();
    await expect(page).toHaveURL(new RegExp(`/o/${state.orgs.demo}/settings/agents$`));
    await expect(page.getByLabel("MCP endpoint")).toHaveValue(`${state.instance}/mcp`);

    // Snippets per client, with the placeholder until a key is made.
    const tabs = page.getByRole("tablist", { name: "Agent" });
    await expect(tabs.getByRole("tab")).toHaveText([
      "Claude Code",
      "Cursor",
      "VS Code",
      "Claude Desktop",
      "Codex",
    ]);
    await expect(page.getByText(/claude mcp add --transport http overmark/)).toBeVisible();
    await expect(page.getByText(/omk_your_key_here/).first()).toBeVisible();
    await tabs.getByRole("tab", { name: "Cursor" }).click();
    await expect(page.getByText(".cursor/mcp.json")).toBeVisible();
    // The "Copied" status lasts 1.5 s, less than a starved CI WebKit took to poll for it (CI run
    // 47945246736): read what was copied and announced from the record instead.
    await page.getByRole("button", { name: "Copy snippet: Cursor, .cursor/mcp.json" }).click();
    await expect.poll(async () => (await copies(page)).announced).toContain("Copied");
    const { copied } = await copies(page);
    expect(copied).toHaveLength(1);
    expect(copied[0]).toContain(`"url": "${state.instance}/mcp"`);
    expect(copied[0]).toContain("Bearer omk_your_key_here");
    for (const tool of MCP_TOOL_NAMES)
      await expect(page.getByText(tool, { exact: true })).toBeVisible();
    await expect(page.getByRole("link", { name: "Manage API keys" })).toHaveAttribute(
      "href",
      `/o/${state.orgs.demo}/settings/api-keys`,
    );

    // A key for an agent: name prefilled, read and write; the result opens on the snippets.
    await page.getByRole("button", { name: "Create a key for an agent" }).click();
    const form = page.getByRole("dialog", { name: "Create API key" });
    await expect(form.getByLabel("Name")).toHaveValue("Claude Code");
    await form.getByLabel("Name").fill(`Agent ${Date.now() % 100000}`);
    await form.getByRole("button", { name: "Create key" }).click();
    const done = page.getByRole("dialog", { name: "API key created" });
    const key = await done.getByRole("textbox").first().inputValue();
    expect(key).toMatch(/^omk_/);
    await expect(
      done.getByText(`--header "Authorization: Bearer ${key}"`, { exact: false }),
    ).toBeVisible();
    await done.getByRole("tab", { name: "VS Code" }).click();
    const vscodeFile = done
      .locator("figure", { hasText: "~/.copilot/mcp-config.json" })
      .locator("pre");
    await expect(vscodeFile).toContainText(`\${OVERMARK_API_KEY}`);
    await expect(vscodeFile).not.toContainText(key);
    await done.getByRole("button", { name: "Done" }).click();
    await expect(done).toHaveCount(0);
    expect(await page.content()).not.toContain(key);

    // The key works on the instance's MCP endpoint: a read-write key sees every tool.
    expect((await listTools(state.instance, key)).sort()).toEqual([...MCP_TOOL_NAMES].sort());
    expect(errors).toEqual([]);
  });

  test("a read-only key is said in the snippets and sees only the read tools", async ({
    page,
    state,
  }) => {
    await signIn(page, state.people.owner, state.password);
    await page.goto(`/o/${state.orgs.demo}/settings/agents`);
    await page.getByRole("button", { name: "Create a key for an agent" }).click();
    const form = page.getByRole("dialog", { name: "Create API key" });
    await form.getByLabel("Name").fill(`Reader ${Date.now() % 100000}`);
    await form.getByRole("checkbox", { name: "Read only" }).click();
    await form.getByRole("button", { name: "Create key" }).click();
    const done = page.getByRole("dialog", { name: "API key created" });
    const key = await done.getByRole("textbox").first().inputValue();
    await expect(done.getByText(/This key is read only/)).toBeVisible();
    await done.getByRole("button", { name: "Done" }).click();
    expect((await listTools(state.instance, key)).sort()).toEqual([...MCP_READ_TOOLS].sort());
  });

  test("a project admin without an organization role has no Agents (MCP)", async ({
    page,
    state,
  }) => {
    await signIn(page, state.people.padmin, state.password);
    await page.goto(`/o/${state.orgs.demo}/settings/agents`);
    await expect(page.getByText("You don’t have access to this.")).toBeVisible();
    await expect(page.getByRole("link", { name: "Agents (MCP)" })).toHaveCount(0);
    // A fresh project moderator neither.
    const member = await freshMember(page, state, state.projects.shop.id, "moderator");
    await member.page.goto(`/o/${state.orgs.demo}/settings/agents`);
    await expect(member.page.getByText("You don’t have access to this.")).toBeVisible();
    await member.page.context().close();
  });
});
