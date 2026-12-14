# <img src="apps/dashboard/public/favicon.svg" alt="" width="32" height="32"> Overmark

Open-source, self-hosted visual feedback and bug reporting for websites.

Add one script tag to a site. The people you invite press a hotkey, click any element and leave a
comment. Overmark saves it with a screenshot, the element's selector, the page URL, the viewport
and recent console errors, in your own Postgres. You read and answer it as a pin on the page, in a
dashboard, or through a coding agent over MCP.

[v0.1.0](https://github.com/overmark-io/overmark/releases/tag/v0.1.0) is available as a public Docker image
for amd64 and arm64: `ghcr.io/overmark-io/overmark:v0.1.0` (also `:latest`). See [SELF-HOSTING.md](SELF-HOSTING.md).

https://overmark.io

<!-- Screenshot: the widget toolbar with a pinned thread on a demo shop page, and the dashboard's
comment view. To be added before launch (docs/images/, not committed yet). -->

## What it does

- **Comments pinned to elements.** A pin finds its element again by CSS selector, XPath or text
  when the page changes. If none of them match, the comment is listed under "Not found on the page", never dropped.
- **Context with every comment:** screenshot (taken in the browser, masked where you ask),
  selector, URL and title, viewport and pixel ratio, user agent, recent console errors.
- **Threads:** replies, `@mentions`, assignees, open / in progress / resolved, following, and an
  inbox in both the widget and the dashboard.
- **Small loader.** The tag loads a script under 2 kB. The toolbar (about 51 kB gzipped) is only
  downloaded when someone opens it.
- **Organizations, projects and roles.** Organization owners and admins; project admins,
  moderators and reporters; invite links that carry a role. Guests need only a name.
- **Email** over your SMTP server: invitations, and notifications batched into one email per
  person and project, with your logo and colour.
- **REST API, MCP server and webhooks** for scripts, coding agents and other tools.

## Quick start

Overmark runs as one app container plus Postgres, on one hostname.

**Docker Compose** with Caddy for HTTPS:

```sh
mkdir overmark && cd overmark
curl -fsSLO https://raw.githubusercontent.com/overmark-io/overmark/main/docker-compose.yml
curl -fsSLO https://raw.githubusercontent.com/overmark-io/overmark/main/Caddyfile
curl -fsSLO https://raw.githubusercontent.com/overmark-io/overmark/main/install.sh
sh install.sh        # asks for your domain and admin email, writes .env
docker compose up -d
```

Then open your domain and sign up straight away: the first account becomes the instance admin.
Email, S3 storage, backups and upgrades are in [SELF-HOSTING.md](SELF-HOSTING.md).

**Coolify:** add this repository as a public repository with the Docker Compose build pack and
`/docker-compose.coolify.yml`. Coolify generates the secrets. Steps in
[docs/COOLIFY.md](docs/COOLIFY.md).

## Embedding the widget

Create a project in the dashboard, add your site's domain, and copy the tag from its Install tab:

```html
<script src="https://feedback.example.com/w.js" data-project="pk_…" async></script>
```

Invite people from the project's People tab. They open the toolbar with `Alt+Shift+O`, an invite
link, a button with `data-overmark-open`, or `window.Overmark.open()`. If your site has a
Content-Security-Policy, it needs the instance in `script-src` and `connect-src`, and `data:` in
`img-src` for screenshots. Attributes, triggers, CSP and masking: [docs/widget.md](docs/widget.md).

## Coding agents (MCP)

Overmark serves MCP at `https://<your instance>/mcp`. Create an API key under **Organization
settings → Agents (MCP)**, add the server to a coding agent (snippets for Claude Code, Cursor, VS Code,
Claude Desktop and Codex are in [docs/mcp.md](docs/mcp.md)), and the agent can list the comments on the page it is working on, read the selector,
console logs and screenshot, reply, and resolve the thread. For Claude Code:

```sh
claude mcp add --transport http overmark "https://feedback.example.com/mcp" \
  --header "Authorization: Bearer omk_your_key_here"
```

Comments are written by your site's visitors, so treat what an agent reads there like any
outside bug report. Setup for each client, the seven tools and limits: [docs/mcp.md](docs/mcp.md).
The same data is available over the [REST API](docs/api.md).

## Webhooks

Each project can send comment and reply events (created, updated, deleted) to up to 10 endpoints.
Requests are signed the [Standard Webhooks](https://www.standardwebhooks.com/) way, retried for
about a day, and only sent to public https addresses unless the operator allows a private host.
Payloads and signature verification in Node: [docs/webhooks.md](docs/webhooks.md).

## Tech stack

TypeScript throughout, in a pnpm and Turborepo monorepo.

| Part                             | Built with                                                                                            |
| -------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `apps/server`                    | Node, Hono, Better Auth, Drizzle ORM on Postgres, Nodemailer with React Email, the MCP TypeScript SDK |
| `apps/dashboard`                 | React, Vite, TanStack Router and Query, Tailwind, shadcn/ui                                           |
| `packages/widget`                | Preact in a Shadow DOM, `modern-screenshot`, `@medv/finder`                                           |
| `packages/db`, `packages/shared` | Schema and migrations; zod schemas and types shared by all three                                      |

One process serves the API, the dashboard and the widget. Database migrations run on start.

## Development

You need Node 26, pnpm and a local Postgres; Docker isn't needed for development.

```sh
cp .env.example .env    # set AUTH_SECRET: openssl rand -base64 48
pnpm install
pnpm db:create
pnpm dev
```

`pnpm test`, `pnpm typecheck` and `pnpm lint` run the checks. More in
[SELF-HOSTING.md](SELF-HOSTING.md#local-development).

## Contributing

Issues and pull requests are welcome on GitHub. For anything larger than a small fix, open an
issue first so we can agree on the approach. Run `pnpm lint`, `pnpm typecheck` and `pnpm test`
before you open a pull request.

## License

The server, dashboard and database packages are [AGPL-3.0](LICENSE). The widget in
`packages/widget`, the only code that runs on your visitors' pages, is
[MIT](packages/widget/LICENSE), and so is `packages/shared` ([MIT](packages/shared/LICENSE)), the
types, schemas and colours the widget bundles. Embedding the widget on a client's site creates no
copyleft obligations for that site.

Every email Overmark sends ends with a "Powered by Overmark" line linking to overmark.io. There
is no setting to remove it yet.
