import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { gzipSync } from "node:zlib";
import { build, type InlineConfig } from "vite";
import pkg from "./package.json" with { type: "json" };

// The widget build (widget design §1.1, screenshots design §4.1): the capture chunk first, then the
// bundle with the chunk's name compiled in, then the loader with the bundle's name, then the
// manifest. Each file is named by its content hash; `dist` holds exactly one of each.

const here = import.meta.dirname;

type Size = { raw: number; gzip: number };

export interface BuildResult {
  loader: string;
  app: string;
  capture: string;
  bytes: { loader: Size; app: Size; capture: Size };
}

export interface BuildOptions {
  outDir: string;
  /** Rebuild on change (the app and the loader together), until the process ends. */
  watch?: boolean;
  /** Called after every (re)build. */
  onBuild?: (result: BuildResult) => void;
}

const sizes = (file: string) => {
  const body = readFileSync(file);
  return { raw: body.length, gzip: gzipSync(body, { level: 9 }).length };
};

const common = (): InlineConfig => ({
  root: here,
  configFile: false,
  logLevel: "warn",
  mode: "production",
  publicDir: false,
  // Classic `h()` calls: shorter output than the automatic runtime's `jsx()` with `children`.
  oxc: {
    include: /\.tsx$/,
    // `development: false` even when the process runs with NODE_ENV=test (vitest runs this
    // build): otherwise every element carries `__source` and the bundle grows by 3 kB gzip.
    jsx: { runtime: "classic", pragma: "_h", pragmaFrag: "_F", development: false },
    jsxInject: `import { h as _h, Fragment as _F } from "preact"`,
  },
});

/** terser over a finished file: 2 passes (widget design deviation B1). */
async function squeeze(file: string, module: boolean) {
  const { minify } = await import("terser");
  const min = await minify(readFileSync(file, "utf8"), {
    ecma: 2020,
    module,
    compress: { passes: 2, pure_getters: true },
    mangle: { toplevel: true },
  });
  if (!min.code) throw new Error("terser produced no output");
  return min.code;
}

/** Renames `file` to `<prefix>.<16 hex of its sha256>.<ext>`. */
function hashName(outDir: string, file: string, prefix: string, ext: string): string {
  const hash = createHash("sha256").update(readFileSync(file)).digest("hex").slice(0, 16);
  const name = `${prefix}.${hash}.${ext}`;
  renameSync(file, join(outDir, name));
  return name;
}

/** The capture chunk (screenshots design §4.1): an ES module for `import()`, one file. */
async function buildCapture(outDir: string): Promise<string> {
  await build({
    ...common(),
    build: {
      outDir,
      emptyOutDir: false,
      target: "es2022",
      cssTarget: ["chrome114", "edge114", "firefox125", "safari17"],
      sourcemap: false,
      minify: true,
      copyPublicDir: false,
      reportCompressedSize: false,
      rolldownOptions: {
        input: join(here, "src/capture/index.ts"),
        // Keep the entry's exports: the main bundle calls them.
        preserveEntrySignatures: "strict",
        output: { format: "es", entryFileNames: "capture.mjs", codeSplitting: false },
      },
    },
  });
  const file = join(outDir, "capture.mjs");
  writeFileSync(file, await squeeze(file, true));
  return hashName(outDir, file, "capture", "mjs");
}

async function buildApp(outDir: string, capture: string): Promise<string> {
  await build({
    ...common(),
    define: {
      __OM_VERSION__: JSON.stringify(process.env.OVERMARK_BUILD_VERSION ?? pkg.version),
      __OM_CAPTURE__: JSON.stringify(capture),
    },
    build: {
      outDir,
      emptyOutDir: false,
      target: "es2022",
      // The supported browsers (widget design §0): no polyfills for older `color-scheme`.
      cssTarget: ["chrome114", "edge114", "firefox125", "safari17"],
      sourcemap: false,
      minify: true,
      copyPublicDir: false,
      reportCompressedSize: false,
      // The one dynamic import (the capture chunk) needs no preload helper: in library mode Vite
      // leaves `import()` as written.
      modulePreload: false,
      lib: { entry: join(here, "src/app/index.ts"), formats: ["iife"], name: "overmark" },
      rolldownOptions: {
        input: join(here, "src/app/index.ts"),
        // One file: the IIFE format cannot split chunks, so dynamic imports are inlined.
        output: { format: "iife", entryFileNames: "app.js", codeSplitting: false },
      },
    },
  });
  const file = join(outDir, "app.js");
  // A second pass with terser over the whole IIFE: about 450 bytes gzip less than the default
  // minifier alone, which keeps the bundle inside its budget (widget design §1.5).
  const code = await squeeze(file, false);
  // lightningcss declares `--lightningcss-light/dark` with every `color-scheme` for a
  // `light-dark()` fallback; the widget never uses `light-dark()`, so they go (about 30 B gzip).
  writeFileSync(file, code.replace(/--lightningcss-(?:light|dark):[^;}]*;?/g, ""));
  return hashName(outDir, file, "app", "js");
}

async function buildLoader(outDir: string, app: string): Promise<void> {
  await build({
    ...common(),
    define: { __OM_APP__: JSON.stringify(app) },
    build: {
      outDir,
      emptyOutDir: false,
      target: "es2022",
      sourcemap: false,
      minify: true,
      copyPublicDir: false,
      reportCompressedSize: false,
      rolldownOptions: {
        input: join(here, "src/loader/index.ts"),
        output: { format: "iife", entryFileNames: "w.js" },
      },
    },
  });
}

async function once(outDir: string): Promise<BuildResult> {
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });
  const capture = await buildCapture(outDir);
  const app = await buildApp(outDir, capture);
  await buildLoader(outDir, app);
  const left = readdirSync(outDir).filter((f) => f !== "w.js" && f !== app && f !== capture);
  for (const f of left) rmSync(join(outDir, f), { recursive: true, force: true });
  const result: BuildResult = {
    loader: "w.js",
    app,
    capture,
    bytes: {
      loader: sizes(join(outDir, "w.js")),
      app: sizes(join(outDir, app)),
      capture: sizes(join(outDir, capture)),
    },
  };
  writeFileSync(join(outDir, "manifest.json"), `${JSON.stringify(result, null, 2)}\n`);
  return result;
}

export async function buildWidget(options: BuildOptions): Promise<BuildResult> {
  const outDir = resolve(options.outDir);
  const result = await once(outDir);
  options.onBuild?.(result);
  if (options.watch) {
    const { watch } = await import("node:fs");
    let timer: NodeJS.Timeout | undefined;
    let running = false;
    let again = false;
    const rebuild = async () => {
      if (running) {
        again = true;
        return;
      }
      running = true;
      try {
        options.onBuild?.(await once(outDir));
      } catch (error) {
        console.error("widget build failed:", (error as Error).message);
      } finally {
        running = false;
        if (again) {
          again = false;
          void rebuild();
        }
      }
    };
    watch(join(here, "src"), { recursive: true }, (_event, file) => {
      if (file && /\.test\.tsx?$/.test(String(file))) return;
      clearTimeout(timer);
      timer = setTimeout(rebuild, 100);
    });
  }
  return result;
}

const kb = (n: number) => `${(n / 1024).toFixed(2)} kB`;
export function describeBuild(result: BuildResult): string {
  const { loader, app, capture } = result.bytes;
  return `w.js ${kb(loader.raw)} (gzip ${loader.gzip} B) · ${result.app} ${kb(app.raw)} (gzip ${app.gzip} B) · ${result.capture} ${kb(capture.raw)} (gzip ${capture.gzip} B)`;
}

if (import.meta.main) {
  const watching = process.argv.includes("--watch");
  await buildWidget({
    outDir: join(here, "dist"),
    watch: watching,
    onBuild: (r) => console.log(`widget: ${describeBuild(r)}`),
  });
}
