# Self-hosting Overmark

Overmark runs as one app container plus Postgres and needs one hostname. Docker is how you
deploy it. For local development you don't need Docker; see [Local development](#local-development).

> [v0.1.0](https://github.com/overmark-io/overmark/releases/tag/v0.1.0) is available as a public Docker image
> for amd64 and arm64: `ghcr.io/overmark-io/overmark:v0.1.0` (also `:latest`).

- [Plain Docker](#plain-docker) (this page): Docker Compose with Caddy for automatic HTTPS.
- [Coolify](docs/COOLIFY.md): deploy straight from this repository; Coolify generates the secrets.

Using Overmark once it runs: [embedding the widget](docs/widget.md), [REST API](docs/api.md),
[coding agents over MCP](docs/mcp.md), [webhooks](docs/webhooks.md).

## Plain Docker

You need a server with Docker Engine and the Compose plugin (v2.24 or newer), a domain whose
DNS points at the server, and ports 80 and 443 open.

```sh
mkdir overmark && cd overmark
curl -fsSLO https://raw.githubusercontent.com/overmark-io/overmark/main/docker-compose.yml
curl -fsSLO https://raw.githubusercontent.com/overmark-io/overmark/main/Caddyfile
curl -fsSLO https://raw.githubusercontent.com/overmark-io/overmark/main/install.sh
sh install.sh
docker compose up -d
```

`install.sh` asks for your domain and admin email, generates `AUTH_SECRET` and
`POSTGRES_PASSWORD` with `openssl` and writes `.env`. It never overwrites an existing `.env` and
doesn't start anything. For a non-interactive install:

```sh
sh install.sh --domain feedback.example.com --email you@example.com [--version v0.1.0]
# or: DOMAIN=feedback.example.com ADMIN_EMAIL=you@example.com sh install.sh
```

`docker compose up -d` starts three services (screenshots live in the app's `overmark-data`
volume):

| Service    | What it does                                                                   |
| ---------- | ------------------------------------------------------------------------------ |
| `overmark` | The app on port 3000 (internal only). Runs database migrations on every start. |
| `postgres` | Postgres 17, data in the `postgres-data` volume. Not reachable from outside.   |
| `caddy`    | Gets and renews the TLS certificate for `DOMAIN` and proxies to the app.       |

Then open `https://DOMAIN` and sign up with `ADMIN_EMAIL` straight away. Who becomes the
instance admin depends on whether email is configured:

- **Without SMTP** (the default): the first person to sign up becomes the instance admin. Only
  `ADMIN_EMAIL` can register first, but nothing checks that whoever types it owns that mailbox,
  so anyone who knows or guesses the address and reaches the instance before you takes the role.
  Sign up immediately after deploying. The server logs a warning at every start until an
  instance admin exists, and `GET /api/v1/instance` reports `setupRequired: true` until then.
- **With SMTP**: the role goes to the first account whose address is confirmed through the
  emailed link (only `ADMIN_EMAIL`, when it is set). The pin plus that confirmation is real
  protection: a stranger who signs up with your address first never gets the role, and the
  password they chose is deleted when you open the confirmation link in your own browser.

Check the status with `docker compose ps` (`overmark` should be `healthy`) and read the logs with
`docker compose logs -f overmark`. Logs are JSON lines.

## Environment variables

The server needs only three variables. With `docker-compose.yml` you set them through `.env`,
and compose works out the first and third for you:

| Variable                | Required       | Description                                                                                                                                         |
| ----------------------- | -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DATABASE_URL`          | yes            | Postgres URL. Compose builds it from `POSTGRES_PASSWORD` unless you set it.                                                                         |
| `AUTH_SECRET`           | yes            | At least 32 characters; signs sessions. Changing it signs everyone out and breaks webhook signing (see [Webhooks](#webhooks)).                      |
| `PUBLIC_URL`            | yes            | The URL people use. Compose sets it to `https://${DOMAIN}`.                                                                                         |
| `LOG_LEVEL`             | no             | `fatal`, `error`, `warn`, `info` (default), `debug`, `trace` or `silent`.                                                                           |
| `INSTANCE_ADMIN_EMAIL`  | no             | Only this address can sign up first and become the instance admin; without SMTP that alone is no protection (see above). From `ADMIN_EMAIL`.        |
| `TRUSTED_PROXY_HOPS`    | no             | Reverse proxies in front of Overmark that append to `X-Forwarded-For`. Default `1` (Caddy, Coolify). Set `0` if the server is exposed directly.     |
| `OVERMARK_CLOUD`        | no             | `true` for the hosted cloud: open sign-up by default, `INSTANCE_ADMIN_EMAIL`, SMTP and admin 2FA required. Default `false`.                         |
| `OVERMARK_BILLING`      | no             | `true` turns on plan limits; only with `OVERMARK_CLOUD=true`. Default `false`.                                                                      |
| `POLAR_*`               | no             | Reserved for the hosted service; refused unless hosted billing is enabled.                                                                          |
| `SMTP_HOST`             | no             | SMTP server for invitations, verification, password reset and magic links. Unset: email is off (see below).                                         |
| `SMTP_PORT`             | no             | Default `587` (STARTTLS). Use `465` for TLS from the start.                                                                                         |
| `SMTP_SECURE`           | no             | `true` for TLS from the first byte. Default `true` on port 465, else `false`.                                                                       |
| `SMTP_USER`             | no             | SMTP user name; unset connects without authentication.                                                                                              |
| `SMTP_PASSWORD`         | no             | SMTP password.                                                                                                                                      |
| `SMTP_FROM`             | with SMTP_HOST | Sender address, e.g. `overmark@example.com`. The display name is the brand name of each email.                                                      |
| `NOTIFY_DIGEST_SECONDS` | no             | Seconds comment notifications are collected before one email goes out, `0`–`3600`. Default `300` (see [Notification emails](#notification-emails)). |
| `STORAGE_DRIVER`        | no             | `local`, `s3` or `off` (see [Screenshots and storage](#screenshots-and-storage)). Unset: `s3` with `S3_BUCKET`, else `local`.                       |
| `STORAGE_DIR`           | no             | `local` only: an absolute path. The image sets `/data` (the `overmark-data` volume).                                                                |
| `S3_BUCKET`             | with s3        | Bucket name.                                                                                                                                        |
| `S3_REGION`             | no             | Default `us-east-1`; `auto` for Cloudflare R2.                                                                                                      |
| `S3_ENDPOINT`           | no             | Unset for AWS; `https://host[:port]` for R2, MinIO and others (no path). `http://` in production only for private addresses.                        |
| `S3_ACCESS_KEY_ID`      | with s3        | Access key.                                                                                                                                         |
| `S3_SECRET_ACCESS_KEY`  | with s3        | Secret key.                                                                                                                                         |
| `S3_SESSION_TOKEN`      | no             | Only for temporary credentials.                                                                                                                     |
| `S3_FORCE_PATH_STYLE`   | no             | `true` for MinIO and most self-hosted stores (`<endpoint>/<bucket>/…`). Default `false`.                                                            |
| `S3_PREFIX`             | no             | Folder inside the bucket, e.g. `overmark/` (one to four folders, each ending in `/`).                                                               |
| `WEBHOOK_ALLOWED_HOSTS` | no             | Private hosts webhooks may reach: host names and CIDRs, comma-separated, e.g. `n8n,10.0.5.0/24` (see [Webhooks](#webhooks)).                        |

Without `SMTP_HOST` the instance works without email: invites give a link to copy, accounts are
not asked to verify their address, and there is no self-service password reset or magic-link
sign-in. With it, emails are queued in Postgres and sent in the background with retries, so a
mail server outage never fails a request.

With SMTP, a new account has to confirm its address before it can sign in. The emailed link
opens a short page with a **Confirm email address** button; opening the link alone changes
nothing, so mail scanners and link previews cannot use it up. Press the button in the browser
you signed up in to keep your password. Pressed anywhere else, the address is still confirmed
and you are signed in there, but the password and name chosen at sign-up are removed (they may
have been someone else's); the page says so, and you set a new password with "forgot password".
A password reset by email also confirms the address. Sign-in links work the same way: the link
opens a page, its button signs you in.

**Turning SMTP on later.** If the instance ran without SMTP when the instance admin signed up,
that account's address was never confirmed. After you set `SMTP_HOST`, use "forgot password"
once with the admin's address: the reset link confirms the address and sets the password. Until
then the server logs a warning at every start, and signing in again asks to confirm the address
first.

### Notification emails

With email on, people get emails about comments: new comments on projects they work on (org
owners and admins, project admins and moderators), replies in threads they follow, mentions,
assignments and their own comments being resolved. Guests who confirmed an address from the
widget get replies and resolutions on their own comments, and mentions. Updates are collected
for `NOTIFY_DIGEST_SECONDS` (5 minutes by default) from the first one, then sent as one email per
person and project. Each email is built when it is sent, from what the recipient may see at that
moment: someone removed from a project in the meantime gets nothing. Without SMTP nothing is
queued at all, and turning SMTP on later does not send old notifications.

Every notification email has an **Unsubscribe** link in its footer and the `List-Unsubscribe`
and `List-Unsubscribe-Post` headers, so Gmail, Yahoo and others can show their own unsubscribe
button (RFC 8058 one-click). Those providers show it only when your DKIM signature covers both
headers; configure your mail server or provider to sign them. The links are signed with
`AUTH_SECRET` and never expire; changing `AUTH_SECRET` makes the unsubscribe links in emails
already sent stop working. Invitations, sign-in links and password emails have no unsubscribe
link and always arrive.

Logos for emails are uploaded under the organization's branding settings (PNG, JPEG or WebP, at
most 256 KB and 2048 × 2048 pixels; a project may use its own). They are kept in the same
[storage](#screenshots-and-storage) as screenshots, so uploads need storage to work. Mail
clients load them anonymously from `/api/v1/logos/<id>`: a public address with an unguessable id
that changes with every upload, cached for a year. A proxy or CDN may cache these responses.

Out of the box a self-hosted instance is invite-only: after the instance admin, people join by
invitation, and only the instance admin creates organizations. Both can be changed in the instance
settings.

Variables used only by `docker-compose.yml`:

| Variable            | Description                                                                    |
| ------------------- | ------------------------------------------------------------------------------ |
| `DOMAIN`            | Hostname Caddy serves and gets a certificate for.                              |
| `ADMIN_EMAIL`       | Let's Encrypt notices; also Overmark's `INSTANCE_ADMIN_EMAIL` (see above).     |
| `OVERMARK_VERSION`  | Image tag to run, e.g. `v0.1.0`. Default `latest`.                             |
| `POSTGRES_PASSWORD` | Password for the bundled Postgres. Only read when its volume is first created. |

If a required variable is missing or invalid, the app exits at startup with a message naming the
variable. [.env.example](.env.example) lists every option.

## Screenshots and storage

When a reporter leaves a comment, the widget can attach a screenshot of what they saw. The
image is sent only when they press Comment. Overmark keeps the file in **storage**, apart from
the database:

- **Local disk** (the default). Files go to `STORAGE_DIR`, which the image sets to `/data`. Both
  compose files mount the `overmark-data` volume there, so screenshots survive upgrades and
  container restarts. In production the server logs a warning when `/data` is not a mounted
  volume, because the files would then be lost when the container is recreated.
- **S3-compatible** (AWS S3, Cloudflare R2, MinIO, …). Set `S3_BUCKET`, the two keys and, for
  anything but AWS, `S3_ENDPOINT`. The bucket must exist and stay private: Overmark serves every
  image itself, after checking that the viewer may see the comment, and never hands out bucket
  URLs. Encryption at rest follows the bucket's default setting. For R2, use
  `S3_REGION=auto` and `S3_ENDPOINT=https://<account-id>.r2.cloudflarestorage.com`. For MinIO,
  `S3_FORCE_PATH_STYLE=true`.
- **Off** (`STORAGE_DRIVER=off`). No screenshots are taken or accepted.

Storage is checked at startup and every 5 minutes (a small probe file is written, read back and
deleted). A failing check does not stop the server: screenshots pause (the widget stops taking
them within a minute), comments keep working, and the state shows in two places. `/api/health`
has `"storage": "ok" | "error" | "off"`, which does not change its status code, so a bucket
outage never makes Docker or Coolify restart a healthy app. The instance settings in the
dashboard show the driver, where files go, the last error and how much is stored. Invalid
settings (a missing key, a malformed endpoint) stop the server at startup with a message naming
the variable, like any other configuration error.

Limits: a screenshot is a WebP, PNG or JPEG of at most 2 MiB and 4096 × 4096 pixels (8.4
megapixels in total), one per comment. The server reads each file's real header, refuses
anything else (SVG, GIF, animations) and strips metadata such as EXIF location data before
storing it. Uploads that no comment claims within an hour are deleted. A screenshot lives as long
as its comment: deleting the comment, the project or the organization deletes the files too (a
background job removes them after the database change, retrying if storage is down). The
comment's author and the project's moderators can remove a screenshot and keep the comment.

Screenshots are served through `/api/v1/attachments/<id>` with `Cache-Control: private, no-cache`;
a proxy or CDN must not cache these responses for other users.

**Site owners with a Content-Security-Policy.** The widget draws the screenshot in the browser
through a `data:` image. A page whose CSP has an `img-src` (or `default-src`) without `data:`
blocks that: comments still work, without the screenshot, and each browser tries again at most
once a week (one CSP report). To allow screenshots, add `data:` to `img-src` (see
[docs/widget.md](docs/widget.md#content-security-policy)).

## Webhooks

Project admins can add webhook endpoints (up to 10 per project) that receive comment events.
The server sends them in the background with retries; a slow or broken receiver never slows
comments down. Events, payloads and signature checks are in [docs/webhooks.md](docs/webhooks.md).

**Private networks.** Webhooks only go to public addresses over https. The address is checked
when the endpoint is saved and again on every send, against the address the connection actually
uses, so a host name that later points inside your network is refused. Redirects are never
followed. To send to a service next to Overmark, such as n8n in the same Docker network, list
it in `WEBHOOK_ALLOWED_HOSTS`:

```sh
WEBHOOK_ALLOWED_HOSTS=n8n,10.0.5.0/24
```

Entries are host names (matched exactly, case-insensitive) or CIDRs. An allowlisted host may use
plain `http://`. Only the instance operator can set this; nobody can from the dashboard, so on a
shared instance organization admins cannot reach your internal services. The server logs the
list at startup as a warning.

**`AUTH_SECRET` and webhook secrets.** Each endpoint's signing secret is stored encrypted with a
key derived from `AUTH_SECRET`. If you change `AUTH_SECRET`, the stored secrets can no longer be
read: deliveries fail with "secret unreadable" until a project admin rotates each endpoint's
secret (and updates the receiver).

## External Postgres

To use a managed Postgres (Neon, Supabase, RDS, ...) instead of the bundled one. It must be
Postgres 15 or later (the schema uses `UNIQUE NULLS NOT DISTINCT`).

1. Set `DATABASE_URL` in `.env`, e.g.
   `DATABASE_URL=postgres://user:password@host:5432/overmark?sslmode=require`.
   The database must exist; Overmark creates its tables on first start.
2. Next to `docker-compose.yml`, create `docker-compose.override.yml`. Compose picks it up
   automatically:

   ```yaml
   services:
     postgres:
       profiles: [bundled-db] # only starts with --profile bundled-db, so never by default
     overmark:
       depends_on: !reset {}
   ```

3. `docker compose up -d`. Only `overmark` and `caddy` start.

## Upgrades

```sh
# set OVERMARK_VERSION in .env to the new tag (or leave it at latest)
docker compose pull
docker compose up -d
```

Migrations run automatically when the new container starts. A lock makes this safe even if two
containers start at once. Back up first (see below). If a migration cannot be applied, the
server stops without changing anything and its log line ends with what to do (for example, an
old `member` row with a role other than owner or admin: the message gives the SQL to fix it).

Overmark sets three limits on its own database connections: a statement may run 30 s, a lock
wait lasts at most 10 s, and a transaction left idle for 15 s is ended. A managed Postgres or a
connection pooler in front of it must allow these session settings. A request that hits the
lock or statement limit, or loses a rare deadlock between two writes, gets 503 with
`Retry-After` (the log says `database busy`), not a 500. A
request has 15 s to arrive in full (headers within 10 s); slower clients get 408. A client that
disconnects mid-request is logged with status 499.

The widget API (`/api/v1/w/…`) answers only browsers on a project's allowed domains: it checks
`Origin` and sends its own CORS headers, so a proxy or CDN in front of Overmark must pass
`Origin` and `Authorization` through unchanged and must not add CORS headers of its own. Its
rate limits (per visitor address, per guest and per project) are kept in memory in each
container and read the visitor's address as `TRUSTED_PROXY_HOPS` says: set too low, every
visitor shares the proxy's address and public projects soon get 429; set too high, visitors can
pick their own address.

A project's allowed domains decide where the widget runs, which sites guests may join from and
on which pages comments may be left. An entry such as `shop.example.com` or `*.example.com`
means https on the default port; `shop.example.com:8443` means https on that port. `localhost`,
`127.0.0.1` and `[::1]` also allow plain http, on any port unless the entry names one. Any other
plain-http site must be listed with its scheme and, if not 80, its port, for example
`http://staging.example.com:8080`; that entry allows exactly that origin. Entries saved before
this rule that relied on http or a non-default port need updating.

The dashboard's Install tab lists the sites the widget was seen on: when a page on an allowed
domain loads the widget's settings (`/api/v1/w/…/config`), Overmark stores that origin with the
time it was first and last seen (at most one write per origin every 5 minutes per container,
the 50 most recent origins per project, deleted with the project). The origin is stored as the
browser's URL parser writes it (lower-case scheme and host), so differently-cased headers are
one row. Refused origins and the instance's own are never stored. Subdomains allowed by a
wildcard (`*.example.com`) and any port of a bare `localhost` entry are listed as browsers
report them, and anyone can send such an origin; so once the list holds 50 origins, a new one
replaces the least recently seen only if no origin of the project was first seen in the last
minute. Sites that keep loading the widget stay listed. A proxy or CDN that caches `/config` (it is public for 60 s)
only delays this list.

Every API response carries `X-Content-Type-Options: nosniff`, and widget responses
`Vary: Origin`; a proxy or CDN must keep both.

The dashboard's pages send their own `Content-Security-Policy` (no inline script or style, no
framing), `X-Frame-Options: DENY`, `Cross-Origin-Opener-Policy: same-origin`,
`Referrer-Policy: same-origin` and `Permissions-Policy`. A proxy or CDN must not replace these
headers, must not inject scripts or styles into the HTML (analytics, "auto-minify" with inline
code), and must not cache HTML responses: each page is served with `Cache-Control: no-cache`
and can differ per browser (the `overmark-theme` cookie sets light or dark mode in the page
itself). Files under `/assets/` have content hashes in their names and are cached for a year.

## Embedding the widget

Each project has a public key (`pk_…`). The site owner adds one tag to the pages where feedback
is wanted:

```html
<script src="https://feedback.example.com/w.js" data-project="pk_…" async></script>
```

Attributes, triggers, the Content-Security-Policy a site needs (including `img-src data:` for
screenshots) and `data-overmark-mask` are in [docs/widget.md](docs/widget.md). What matters for
the operator:

- **Proxies and CDNs.** Don't add a `Cross-Origin-Opener-Policy` header to `/widget/connect` (the
  account sign-in window needs `window.opener`). `w.js` is cached for 5 minutes (with an ETag),
  the hashed bundle under `/w/` for a year; after an upgrade a page with an old loader fetches the
  new one by itself. Overmark compresses both files itself (Brotli or gzip, by
  `Accept-Encoding`, with `Vary: Accept-Encoding`); a proxy that compresses leaves them alone.
- **Test-only variables.** `OVERMARK_RATE_LIMIT_SCALE` multiplies every built-in rate limit. It
  exists for the widget's demo harness and browser tests, which make many requests from one
  address, and the server refuses to start with it when `NODE_ENV=production`. Do not set it on
  a real instance. The same goes for `OVERMARK_MAIL_CAPTURE_DIR`, which writes emails to a folder
  instead of sending them (refused in production and together with `SMTP_HOST`).

## Agents (MCP)

Coding agents connect to `https://DOMAIN/mcp` with an organization API key; setup for each client
is in [docs/mcp.md](docs/mcp.md). Nothing to configure on the server. `/mcp` answers with plain
JSON, never a server-sent event stream, so a reverse proxy needs no buffering or timeout changes;
it must pass the `Authorization` header through.

## Backups

Everything Overmark stores is in Postgres plus the `overmark-data` volume (or your bucket, with
`STORAGE_DRIVER=s3`), which holds the screenshots. Back up `.env` too: without `AUTH_SECRET` and
`POSTGRES_PASSWORD` a restored database is hard to use.

Dump the bundled database to a file:

```sh
docker compose exec -T postgres pg_dump -U overmark -d overmark -Fc > overmark-$(date +%F).dump
```

Restore into a fresh stack (same `.env`):

```sh
docker compose up -d --wait postgres
docker compose exec -T postgres pg_restore -U overmark -d overmark --clean --if-exists < overmark-2026-01-01.dump
docker compose up -d
```

Archive the screenshots (it can run while the stack is up; a file written during the copy is
either in it or not, never half):

```sh
docker run --rm -v overmark_overmark-data:/data -v "$PWD":/b alpine tar czf /b/overmark-data.tgz -C /data .
```

Restore it into the volume before starting the app:
`docker run --rm -v overmark_overmark-data:/data -v "$PWD":/b alpine tar xzf /b/overmark-data.tgz -C /data`.
A database restored without its screenshots works; the missing images show as "Couldn't load
the screenshot". With S3, back up the bucket with your provider's tools (versioning or
replication).

Run the dump from cron to back up regularly, and copy the files off the server. For a raw copy of
the volume instead, stop the stack first (`docker compose down`, which keeps volumes) and archive
the `overmark_postgres-data` volume.

`docker compose down -v` deletes the volumes, including your database. Don't use `-v` unless you
mean it.

## Local development

You don't need Docker for development. Use a native Postgres (Postgres.app, Homebrew, your
distribution's package) and Node 26:

```sh
cp .env.example .env    # set AUTH_SECRET: openssl rand -base64 48
pnpm install
pnpm db:create          # creates the overmark role and database from DATABASE_URL, if missing
pnpm dev
```

`pnpm db:create` connects as your OS user. If your Postgres superuser is different, set
`DATABASE_ADMIN_URL`. `pnpm test` runs the integration tests against the same database (or
`TEST_DATABASE_URL`).
