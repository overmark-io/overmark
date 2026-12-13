import { cpSync, realpathSync } from "node:fs";
import { isBuiltin } from "node:module";
import { basename, dirname, join } from "node:path";
import { build } from "tsdown";

// Input: a standalone `pnpm deploy --prod` tree. Trace imports, including lazy chunks, with
// the server's bundler, but keep the original Node modules (CJS, ESM, package exports and
// relative paths) unchanged. A new dependency reading non-module assets needs an entry here.
const [source, destination] = process.argv.slice(2);
const root = realpathSync(source);
const modules = join(root, "node_modules");
const keep = new Set();
function include(file) {
  for (let path = file; path !== root && !keep.has(path); path = dirname(path)) keep.add(path);
}

await build({
  config: false,
  entry: [join(root, "dist/index.js")],
  platform: "node",
  deps: { alwaysBundle: [/.*/], onlyBundle: false },
  clean: false,
  write: false,
  plugins: [
    {
      name: "runtime-files",
      buildEnd() {
        for (const id of this.getModuleIds()) {
          // Better Auth probes this optional peer in a try/catch. It isn't installed.
          if (isBuiltin(id) || id === "@opentelemetry/api") continue;
          if (!id.startsWith(`${root}/`)) throw new Error(`Unexpected runtime import: ${id}`);
          include(id);
        }
      },
    },
  ],
});

cpSync(modules, join(destination, "node_modules"), {
  recursive: true,
  verbatimSymlinks: true,
  filter(file) {
    // Traverse @scope directories and retain pnpm's relative links to selected packages.
    if (/\/node_modules\/@[^/]+$/.test(file)) return true;
    if (/^(package\.json$|licen[cs]e|notice|copying)/i.test(basename(file))) return true;
    return keep.has(realpathSync.native(file));
  },
});
cpSync(join(root, "package.json"), join(destination, "package.json"));
cpSync(join(root, "dist"), join(destination, "dist"), {
  recursive: true,
  // Drizzle Kit snapshots are for generating migrations. The migrator reads SQL + journal.
  filter: (file) => !file.endsWith("_snapshot.json"),
});
