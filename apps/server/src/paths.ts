import { existsSync } from "node:fs";
import { join, resolve } from "node:path";

/**
 * Where the server finds its migrations and static assets.
 *
 * Built layout (after `pnpm build`, and in the Docker image), everything next to the bundle:
 *
 *   apps/server/dist/
 *     index.js                 server bundle (node dist/index.js)
 *     migrations/              copy of packages/db/migrations (SQL + meta/_journal.json)
 *     public/widget/w.js       copy of packages/widget/dist
 *     public/dashboard/        copy of apps/dashboard/dist (index.html, assets/)
 *
 * Source layout (tsx in dev, Vitest): read straight from the workspace packages, so
 * `pnpm dev` picks up widget/dashboard rebuilds and new migrations without copying.
 *
 * The bundled layout wins whenever dist/migrations exists next to the running file, so the
 * image only needs the dist folder plus production node_modules.
 */
export interface ServerPaths {
  migrationsFolder: string;
  widgetFile: string;
  dashboardDir: string;
}

export function resolvePaths(here: string = import.meta.dirname): ServerPaths {
  const bundled = join(here, "migrations");
  if (existsSync(join(bundled, "meta", "_journal.json"))) {
    return {
      migrationsFolder: bundled,
      widgetFile: join(here, "public", "widget", "w.js"),
      dashboardDir: join(here, "public", "dashboard"),
    };
  }
  // here = apps/server/src
  const repoRoot = resolve(here, "..", "..", "..");
  return {
    migrationsFolder: join(repoRoot, "packages", "db", "migrations"),
    widgetFile: join(repoRoot, "packages", "widget", "dist", "w.js"),
    dashboardDir: join(repoRoot, "apps", "dashboard", "dist"),
  };
}
