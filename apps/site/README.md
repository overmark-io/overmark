# Overmark site

From the repository root run `pnpm --filter @overmark/site build`. Publish `apps/site/dist` as a separate static site. To regenerate all share cards, install Chromium with `pnpm --filter @overmark/dashboard exec playwright install chromium`, run `pnpm --filter @overmark/site social` after building, then rebuild to copy the JPEGs into `dist`.

Hosting is undecided. The file build targets Cloudflare Pages-style clean URLs: `/pricing` serves `pricing.html` without a redirect. The build writes `dist/_redirects` for single permanent redirects from `/pricing/` and `/pricing.html` (and the other page variants). Keep the top-level `404.html` as the host's custom **404**, not an SPA fallback or redirect. On hosts that normalize slashes before reading redirect rules, configure the equivalent at the edge. Verify both variants take one hop and unknown paths return 404 on the chosen host; Astro preview doesn't run `_redirects`.
