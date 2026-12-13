import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { gzipSync } from "node:zlib";

// Dashboard bundle budgets (restyle design §11, owner decision D1 of 2026-11-20), gzip level 9,
// from Vite's manifest: initial JS for a signed-in person opening /inbox (entry + its static
// imports + the inbox chunk and its static imports) ≤ 190 kB; initial CSS ≤ 20 kB; any other
// lazy chunk ≤ 60 kB, vendor-zod excluded. Fonts are reported, not budgeted (§4.1).
// `measure()` is shared with src/build.test.ts.
//
//   node scripts/size.ts [distDir]   prints the sizes, exits 1 over budget

export const BUDGETS = { initialJs: 190 * 1024, initialCss: 20 * 1024, chunk: 60 * 1024 } as const;

interface ManifestEntry {
  file: string;
  src?: string;
  name?: string;
  isEntry?: boolean;
  isDynamicEntry?: boolean;
  imports?: string[];
  dynamicImports?: string[];
  css?: string[];
}

type Manifest = Record<string, ManifestEntry>;

export interface Sizes {
  initialJs: number;
  initialCss: number;
  initialFiles: string[];
  chunks: { file: string; gzip: number }[];
  entryFile: string;
  inboxFile: string;
  /** Bytes of the woff2 files a Latin-only page can load (Latin subsets, not Latin Extended). */
  latinFonts: number;
  fontFiles: string[];
}

const gz = (dist: string, file: string) =>
  gzipSync(readFileSync(join(dist, file)), { level: 9 }).length;

/** A chunk and everything it imports statically. */
function closure(manifest: Manifest, key: string, seen = new Set<string>()): Set<string> {
  if (seen.has(key)) return seen;
  seen.add(key);
  for (const dep of manifest[key]?.imports ?? []) closure(manifest, dep, seen);
  return seen;
}

export function measure(dist: string): Sizes {
  const manifest = JSON.parse(
    readFileSync(join(dist, ".vite", "manifest.json"), "utf8"),
  ) as Manifest;
  const entryKey = Object.keys(manifest).find((k) => manifest[k]?.isEntry);
  const inboxKey = Object.keys(manifest).find((k) => k.endsWith("src/inbox/InboxScreen.tsx"));
  if (!entryKey || !inboxKey) throw new Error("manifest has no entry or no inbox chunk");
  const initial = new Set([...closure(manifest, entryKey), ...closure(manifest, inboxKey)]);
  const jsFiles = new Set<string>();
  const cssFiles = new Set<string>();
  for (const key of initial) {
    const e = manifest[key];
    if (!e) continue;
    if (e.file.endsWith(".js")) jsFiles.add(e.file);
    for (const css of e.css ?? []) cssFiles.add(css);
  }
  const chunks = Object.values(manifest)
    .filter((e) => e.file.endsWith(".js") && !jsFiles.has(e.file))
    .map((e) => ({ file: e.file, gzip: gz(dist, e.file) }));
  const unique = [...new Map(chunks.map((c) => [c.file, c])).values()];
  const fontFiles = readdirSync(join(dist, "assets")).filter((f) => f.endsWith(".woff2"));
  const latinFonts = fontFiles
    .filter((f) => /-latin-(?!ext)/.test(f))
    .reduce((n, f) => n + statSync(join(dist, "assets", f)).size, 0);
  return {
    latinFonts,
    fontFiles,
    initialJs: [...jsFiles].reduce((n, f) => n + gz(dist, f), 0),
    initialCss: [...cssFiles].reduce((n, f) => n + gz(dist, f), 0),
    initialFiles: [...jsFiles, ...cssFiles],
    chunks: unique,
    entryFile: manifest[entryKey]?.file ?? "",
    inboxFile: manifest[inboxKey]?.file ?? "",
  };
}

export function overBudget(sizes: Sizes): string[] {
  const problems: string[] = [];
  if (sizes.initialJs > BUDGETS.initialJs)
    problems.push(`initial JS ${kb(sizes.initialJs)} > ${kb(BUDGETS.initialJs)}`);
  if (sizes.initialCss > BUDGETS.initialCss)
    problems.push(`initial CSS ${kb(sizes.initialCss)} > ${kb(BUDGETS.initialCss)}`);
  for (const c of sizes.chunks) {
    if (!/vendor-zod/.test(c.file) && c.gzip > BUDGETS.chunk) {
      problems.push(`${c.file} ${kb(c.gzip)} > 60 kB`);
    }
  }
  return problems;
}

const kb = (n: number) => `${(n / 1024).toFixed(1)} kB`;

if (import.meta.main) {
  const dist = resolve(process.argv[2] ?? join(import.meta.dirname, "..", "dist"));
  const sizes = measure(dist);
  console.log(
    `dashboard: initial JS ${kb(sizes.initialJs)} / ${kb(BUDGETS.initialJs)}, CSS ${kb(sizes.initialCss)} / ${kb(BUDGETS.initialCss)} (gzip -9); Latin fonts ${kb(sizes.latinFonts)}`,
  );
  for (const c of [...sizes.chunks].sort((a, b) => b.gzip - a.gzip).slice(0, 6)) {
    console.log(`  ${c.file} ${kb(c.gzip)}`);
  }
  const problems = overBudget(sizes);
  if (problems.length > 0) {
    console.error(`dashboard over budget:\n  ${problems.join("\n  ")}`);
    process.exit(1);
  }
}
