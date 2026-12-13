import { MCP_TOOL_NAMES } from "@overmark/shared/mcp";
import { describe, expect, it } from "vitest";
import {
  type AgentClient,
  agentSnippets,
  KEY_PLACEHOLDER,
  MCP_REMOTE,
  TOOL_LINES,
} from "./agent-snippets";

// MCP and webhooks design §6.1: each snippet parses where it is JSON or TOML, carries the URL and
// the key, and VS Code's file never holds the key.

const URL_ = "https://overmark.example.com/mcp";
const KEY = "omk_abcDEF123_secret";

function byId(key: string | null, url = URL_): Record<AgentClient, { code: string[] }> {
  const out = {} as Record<AgentClient, { code: string[] }>;
  for (const s of agentSnippets(url, key)) out[s.id] = { code: s.blocks.map((b) => b.code) };
  return out;
}

/** The tiny TOML subset the Codex snippet uses: one table of `key = "string"` lines. */
function parseToml(text: string): Record<string, Record<string, string>> {
  const out: Record<string, Record<string, string>> = {};
  let table: Record<string, string> | null = null;
  for (const line of text.split("\n")) {
    const header = /^\[([a-z_.]+)\]$/.exec(line);
    if (header?.[1]) {
      table = {};
      out[header[1]] = table;
      continue;
    }
    const pair = /^([a-z_]+) = (".*")$/.exec(line);
    if (!pair?.[1] || !pair[2] || !table) throw new Error(`not TOML here: ${line}`);
    table[pair[1]] = JSON.parse(pair[2]) as string;
  }
  return out;
}

describe("agent snippets", () => {
  it("one per client, in the design's order", () => {
    expect(agentSnippets(URL_, null).map((s) => s.name)).toEqual([
      "Claude Code",
      "Cursor",
      "VS Code",
      "Claude Desktop",
      "Codex",
    ]);
  });

  it("Claude Code: an HTTP server with the bearer header", () => {
    expect(byId(KEY)["claude-code"].code).toEqual([
      `claude mcp add --transport http overmark "${URL_}" \\\n  --header "Authorization: Bearer ${KEY}"`,
    ]);
  });

  it("Cursor: valid JSON with the URL and the key", () => {
    const parsed = JSON.parse(byId(KEY).cursor.code.join(""));
    expect(parsed).toEqual({
      mcpServers: { overmark: { url: URL_, headers: { Authorization: `Bearer ${KEY}` } } },
    });
  });

  it("VS Code: valid JSON with an environment reference, never the key", () => {
    const [file = "", shell] = byId(KEY).vscode.code;
    expect(file).not.toContain(KEY);
    expect(file).not.toContain("omk_");
    const parsed = JSON.parse(file);
    expect(parsed.mcpServers.overmark).toEqual({
      type: "http",
      url: URL_,
      headers: { Authorization: `Bearer \${OVERMARK_API_KEY}` },
      tools: ["*"],
    });
    expect(shell).toBe(`export OVERMARK_API_KEY="${KEY}"`);
  });

  it("Claude Desktop: valid JSON running the pinned mcp-remote with the key in env", () => {
    const parsed = JSON.parse(byId(KEY)["claude-desktop"].code.join(""));
    expect(parsed.mcpServers.overmark).toEqual({
      command: "npx",
      args: ["-y", MCP_REMOTE, URL_, "--header", `Authorization:\${OVERMARK_AUTH}`],
      env: { OVERMARK_AUTH: `Bearer ${KEY}` },
    });
    expect(MCP_REMOTE).toBe("mcp-remote@0.17.1");
  });

  it("Codex: valid TOML naming the environment variable, the key only in the export", () => {
    const [file = "", shell] = byId(KEY).codex.code;
    expect(file).not.toContain(KEY);
    expect(parseToml(file)).toEqual({
      "mcp_servers.overmark": { url: URL_, bearer_token_env_var: "OVERMARK_API_KEY" },
    });
    expect(shell).toBe(`export OVERMARK_API_KEY="${KEY}"`);
  });

  it("without a key every snippet shows the placeholder", () => {
    for (const s of agentSnippets(URL_, null)) {
      const all = s.blocks.map((b) => b.code).join("\n");
      expect(all).toContain(URL_);
      if (s.id !== "vscode" && s.id !== "codex") expect(all).toContain(KEY_PLACEHOLDER);
    }
    expect(byId(null).codex.code[1]).toContain(KEY_PLACEHOLDER);
  });

  it("shell and TOML quoting survive odd characters in the URL", () => {
    const odd = 'https://h.example/mcp?a="b"&c=$d';
    const s = byId(KEY, odd);
    expect(s["claude-code"].code[0]).toContain('"https://h.example/mcp?a=\\"b\\"&c=\\$d"');
    expect(parseToml(s.codex.code[0] ?? "")["mcp_servers.overmark"]?.url).toBe(odd);
  });

  it("a line for every tool the server has", () => {
    expect(Object.keys(TOOL_LINES).sort()).toEqual([...MCP_TOOL_NAMES].sort());
  });
});
