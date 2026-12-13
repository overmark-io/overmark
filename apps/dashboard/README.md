# @overmark/dashboard

The Overmark dashboard: a React single-page app that the server serves at `/`. Design:
`.xano/docs/2026-11-17-dashboard-design.md`.

## Run it with hot reload

```sh
pnpm build
TEST_DATABASE_URL=postgres://… pnpm --filter @overmark/widget demo   # seeded instance on :3210
pnpm --filter @overmark/dashboard dev                                 # Vite on :5173
```

Open http://localhost:5173 and sign in as `owner@demo.test` / `overmark-demo-1` (other people:
`http://127.0.0.1:3200/__demo/state.json`). Vite proxies `/api`, `/w.js`, `/w/` and `/widget/` to
`DASHBOARD_API` (default `http://localhost:3210`); the demo instance runs with
`NODE_ENV=development`, so it trusts `http://localhost:5173` for cookies and CSRF.

The demo runs with email on: every message is captured, never sent. Read the newest one for an
address at `http://127.0.0.1:3200/__demo/mail?to=<email>` (its `links` hold the confirmation,
sign-in, reset and invite links). `DEMO_NO_EMAIL=1` runs without email; `DEMO_EMPTY=1` starts
on an empty database to try the first-run setup. To try a project created in the dashboard on an
allowed host page, add `127.0.0.1:3200` to its domains and open
`http://127.0.0.1:3200/site?project=<its pk_ key>`.

## Tests

- `pnpm test` (root) runs the unit and component tests in `src/**/*.test.ts(x)` (Vitest, jsdom
  where a file says so) and `src/build.test.ts`, which builds the app and enforces the bundle
  budgets: initial JS for `/inbox` ≤ 150 kB gzip, CSS ≤ 15 kB, other chunks ≤ 60 kB.
  `pnpm --filter @overmark/dashboard build` prints the same sizes.
- `pnpm --filter @overmark/dashboard e2e` runs the browser tests in `e2e/` against the demo
  harness (needs `TEST_DATABASE_URL` and `pnpm build`), then `setup.spec.ts` on an empty
  database on ports 3230–3232. Chromium runs everything, WebKit and Firefox the `@cross` specs,
  tablet and phone widths the `@responsive` ones. `visual.spec.ts` writes screenshots of key
  screens (3 widths × 2 themes) to `test-results/shots`, or to `OVERMARK_SHOTS_DIR`;
  `walkthrough.spec.ts` saves its steps to `OVERMARK_WALK_DIR` when set.

## Rules

- Values from the API are rendered as text: no `dangerouslySetInnerHTML`, no HTML strings
  (`src/safety.test.ts` scans for them).
- Controls are shown from capability booleans in API responses (`me.can`, `organizations[].can`,
  `project.can`), never from role names.
- zod only in lazily loaded chunks; the entry imports `@overmark/shared/types` and the other
  zod-free subpaths.
