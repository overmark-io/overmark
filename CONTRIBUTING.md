# Contributing to Overmark

Thanks for looking. Bug reports, doc fixes and pull requests are all welcome.

## Before you start

- **Small fixes** (typos, an obvious bug, a missing doc line): open a pull request.
- **Anything bigger** (a new feature, a new dependency, a change to the database schema, the API
  or the widget's size): open an issue first, so we agree on the approach before you spend time
  on it.
- **Security problems** go through [SECURITY.md](SECURITY.md), never a public issue.

## Setting up

You need Node 26, pnpm 12.18.0 and a local Postgres 15 or later. Docker isn't needed for development.

```sh
cp .env.example .env    # set AUTH_SECRET: openssl rand -base64 48
pnpm install --frozen-lockfile
pnpm db:create
pnpm dev
```

`pnpm db:create` connects as your OS user; set `DATABASE_ADMIN_URL` if your Postgres superuser is
someone else. More in [SELF-HOSTING.md](SELF-HOSTING.md#local-development).

## Checks

Run these before you open a pull request. CI runs the same, plus browser tests and a Docker
build.

```sh
pnpm lint
pnpm typecheck
# The default local database comes from db:create. Set TEST_DATABASE_URL explicitly
# to require connectivity; use a local test role with CREATEDB.
pnpm test
```

CI checks that database tests ran and smoke-tests the amd64 image against Postgres.
Browser tests need Postgres, Playwright Chromium, WebKit and Firefox, and a root `pnpm build` first:

```sh
pnpm build
pnpm --filter @overmark/widget e2e
pnpm --filter @overmark/dashboard e2e
```

## Things that are easy to break

- **Widget size.** Tests enforce byte budgets on the loader, the toolbar bundle and the screenshot
  chunk (`packages/widget/src/build.test.ts`), and on the dashboard's bundles
  (`apps/dashboard/scripts/size.ts`). If your change needs more, say so in the issue first.
- **Image.** `apps/server/scripts/image.mjs` traces server imports. Include non-module runtime assets explicitly and check compatibility with musl.
- **Permissions.** Recheck permissions inside write transactions. Follow an existing
  route in `apps/server/src/http/v1/` rather than calling a service directly.
- **Generated files.** The Better Auth schema and the `*.generated.css` token files are generated;
  don't edit them by hand. Migrations come from `drizzle-kit generate`.
- **Licenses.** `packages/widget` and `packages/shared` are MIT; the widget bundles shared and runs on
  other people's sites. Don't import AGPL code into either.

## Pull requests

- One change per pull request, with a short description of what and why.
- Add or update tests for behaviour you change.
- Update the docs (`README.md`, `SELF-HOSTING.md`, `docs/`) when users or operators would notice.


## License

By contributing you agree that your work is licensed under AGPL-3.0-only, except in
`packages/widget` and `packages/shared`, which are MIT.
