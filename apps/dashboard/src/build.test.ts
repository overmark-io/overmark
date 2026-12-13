import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "vite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BUDGETS, measure, overBudget, type Sizes } from "../scripts/size";

// Builds into a temporary folder and checks the
// budgets, that the entry chunk carries no zod, that no chunk writes <style>
// elements (CSP) and the Latin font total. Runs inside `pnpm test`, so CI enforces it.

const root = resolve(import.meta.dirname, "..");

describe("dashboard build", () => {
  let out: string;
  let sizes: Sizes;

  beforeAll(async () => {
    out = mkdtempSync(join(tmpdir(), "overmark-dashboard-"));
    // Vitest runs with NODE_ENV=test, which would build React's development bundle.
    const env = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    try {
      await build({
        root,
        mode: "production",
        configFile: join(root, "vite.config.ts"),
        logLevel: "silent",
        build: { outDir: out, emptyOutDir: true },
      });
    } finally {
      process.env.NODE_ENV = env;
    }
    sizes = measure(out);
  }, 120_000);
  afterAll(() => rmSync(out, { recursive: true, force: true }));

  it(`initial JS for /inbox is at most ${BUDGETS.initialJs / 1024} kB gzip`, () => {
    console.info(`dashboard initial JS: ${(sizes.initialJs / 1024).toFixed(1)} kB gzip`);
    expect(sizes.initialJs).toBeLessThanOrEqual(BUDGETS.initialJs);
  });

  it(`initial CSS is at most ${BUDGETS.initialCss / 1024} kB gzip`, () => {
    console.info(`dashboard initial CSS: ${(sizes.initialCss / 1024).toFixed(1)} kB gzip`);
    expect(sizes.initialCss).toBeLessThanOrEqual(BUDGETS.initialCss);
  });

  it("no other chunk over 60 kB (vendor-zod excluded)", () => {
    expect(overBudget(sizes)).toEqual([]);
  });

  it("the entry and the inbox chunk carry no zod", () => {
    for (const file of [sizes.entryFile, sizes.inboxFile]) {
      expect(readFileSync(join(out, file), "utf8")).not.toContain("ZodError");
    }
    const initial = sizes.initialFiles.filter((f) => f.endsWith(".js"));
    for (const file of initial)
      expect(readFileSync(join(out, file), "utf8"), file).not.toContain("ZodError");
  });

  it("no chunk creates a <style> element (react-style-singleton is shimmed, design §2.3)", () => {
    const js = readdirSync(join(out, "assets")).filter((f) => f.endsWith(".js"));
    expect(js.length).toBeGreaterThan(5);
    const hits = js.filter((f) =>
      /\.type\s*=\s*["'`]text\/css["'`]/.test(readFileSync(join(out, "assets", f), "utf8")),
    );
    expect(hits).toEqual([]);
  });

  it("the fonts a Latin-only page loads are at most 80 kB, and the Latin Inter file is preloaded", () => {
    console.info(`dashboard Latin fonts: ${(sizes.latinFonts / 1024).toFixed(1)} kB woff2`);
    expect(sizes.latinFonts).toBeGreaterThan(0);
    expect(sizes.latinFonts).toBeLessThanOrEqual(80 * 1024);
    const html = readFileSync(join(out, "index.html"), "utf8");
    const preloads = [...html.matchAll(/<link\s[^>]*rel="preload"[^>]*>/g)]
      .filter((m) => m[0].includes('as="font"'))
      .map((m) => /href="([^"]+)"/.exec(m[0])?.[1]);
    // One family since the switch to Inter; code uses the
    // system monospace stack.
    expect(preloads).toHaveLength(1);
    for (const href of preloads) expect(href).toMatch(/^\/assets\/inter-latin-wght-/);
  });

  it("no inline script or style in index.html (the CSP allows neither)", () => {
    const html = readFileSync(join(out, "index.html"), "utf8");
    expect(html).not.toMatch(/<script(?![^>]*\bsrc=)[^>]*>/);
    expect(html).not.toMatch(/<style\b/);
    expect(html).not.toMatch(/\sstyle="/);
  });
});
