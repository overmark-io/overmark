// Config snippets for connecting coding agents to Overmark's MCP endpoint (MCP and webhooks design
// §4.1). Pure: the endpoint and the key come in, text comes out. Each was checked against the
// client's own docs on 2026-11-27 (deviations B). The key appears only where the client has no way
// to read it from the environment, and never in VS Code's file.

export const KEY_PLACEHOLDER = "omk_your_key_here";

export type AgentClient = "claude-code" | "cursor" | "vscode" | "claude-desktop" | "codex";

export interface SnippetBlock {
  /** Where it goes: "Terminal", ".cursor/mcp.json", … */
  label: string;
  code: string;
}

export interface AgentSnippet {
  id: AgentClient;
  name: string;
  blocks: SnippetBlock[];
  /** One plain line under the blocks. */
  note: string | null;
}

/** The package Claude Desktop runs to reach an HTTP server (design owner decision 2). */
export const MCP_REMOTE = "mcp-remote@0.17.1";

const json = (value: unknown) => JSON.stringify(value, null, 2);

/** Double-quoted for a POSIX shell: `"`, `\`, `$` and backticks escaped. */
const shellQuote = (value: string) => `"${value.replace(/["\\$`]/g, (c) => `\\${c}`)}"`;

/** A TOML basic string. */
const tomlString = (value: string) => `"${value.replace(/["\\]/g, (c) => `\\${c}`)}"`;

export function agentSnippets(url: string, key: string | null): AgentSnippet[] {
  const k = key ?? KEY_PLACEHOLDER;
  return [
    {
      id: "claude-code",
      name: "Claude Code",
      blocks: [
        {
          label: "Terminal",
          // Two lines, as in Claude Code's docs, so the header never breaks mid-flag.
          code: `claude mcp add --transport http overmark ${shellQuote(url)} \\\n  --header ${shellQuote(`Authorization: Bearer ${k}`)}`,
        },
      ],
      note: null,
    },
    {
      id: "cursor",
      name: "Cursor",
      blocks: [
        {
          label: ".cursor/mcp.json",
          code: json({
            mcpServers: { overmark: { url, headers: { Authorization: `Bearer ${k}` } } },
          }),
        },
      ],
      note: "Keep this file out of version control: it holds the key.",
    },
    {
      id: "vscode",
      name: "VS Code",
      blocks: [
        {
          label: "~/.copilot/mcp-config.json",
          code: json({
            mcpServers: {
              overmark: {
                type: "http",
                url,
                headers: { Authorization: `Bearer \${OVERMARK_API_KEY}` },
                tools: ["*"],
              },
            },
          }),
        },
        { label: "Shell profile", code: `export OVERMARK_API_KEY=${shellQuote(k)}` },
      ],
      note: "The key stays in your environment, never in the file.",
    },
    {
      id: "claude-desktop",
      name: "Claude Desktop",
      blocks: [
        {
          label: "claude_desktop_config.json",
          code: json({
            mcpServers: {
              overmark: {
                command: "npx",
                args: ["-y", MCP_REMOTE, url, "--header", `Authorization:\${OVERMARK_AUTH}`],
                env: { OVERMARK_AUTH: `Bearer ${k}` },
              },
            },
          }),
        },
      ],
      note: "Needs Node.js. Restart Claude Desktop after saving.",
    },
    {
      id: "codex",
      name: "Codex",
      blocks: [
        {
          label: "~/.codex/config.toml",
          code: `[mcp_servers.overmark]\nurl = ${tomlString(url)}\nbearer_token_env_var = "OVERMARK_API_KEY"`,
        },
        { label: "Shell profile", code: `export OVERMARK_API_KEY=${shellQuote(k)}` },
      ],
      note: null,
    },
  ];
}

/** One line per tool, in the order agents use them (`MCP_TOOL_NAMES`). */
export const TOOL_LINES: Record<string, string> = {
  list_projects: "Projects the key can see, with open, in-progress and resolved counts.",
  list_comments: "Comments on a project or on the page URL you’re working on.",
  get_comment: "One comment with its element, viewport, console logs, screenshot and replies.",
  list_people: "People who can be assigned or mentioned.",
  reply_to_comment: "Reply under the key’s name, with mentions.",
  update_comment_status: "Mark a comment open, in progress or resolved.",
  assign_comment: "Assign a comment to someone, or unassign it.",
};
