import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type BuildResult, buildWidget } from "../build";

// Widget design §1.5, screenshots design §10.4: the three size budgets, a loader that names the
// bundle and a bundle that names the capture chunk, each by its content hash, exactly one of
// each, no zod, no screenshot library in the bundle and no Preact in the chunk. Runs inside
// `pnpm test`, so CI enforces it.

const LOADER_BUDGET = 2048;
/**
 * 51 264 bytes gzip: raised from 45 kB after build step 4's review (deviation C1), from 48 kB for
 * the movable toolbar (owner, 2026-11-21; widget design §14), then by 64 B from 50 kB for the green
 * Resolve button (owner, 2026-12-16). Not to be raised further without asking the owner.
 */
const APP_BUDGET = 50 * 1024 + 64;
/**
 * The capture chunk (screenshots design §4.1): 20 kB gzip (20 480 bytes), raised from 18 kB by
 * the owner on 2026-11-22 for the review fixes (lightbox Remove, wider redaction; R-fixes).
 */
const CAPTURE_BUDGET = 20 * 1024;

describe("widget build", () => {
  let out: string;
  let result: BuildResult;

  beforeAll(async () => {
    out = mkdtempSync(join(tmpdir(), "overmark-widget-"));
    result = await buildWidget({ outDir: out });
  }, 120_000);
  afterAll(() => rmSync(out, { recursive: true, force: true }));

  const gz = (name: string) => gzipSync(readFileSync(join(out, name)), { level: 9 }).length;

  it("dist holds w.js, one app.<hash>.js, one capture.<hash>.mjs and manifest.json", () => {
    const files = readdirSync(out).sort();
    expect(files).toHaveLength(4);
    expect(files).toContain("w.js");
    expect(files).toContain("manifest.json");
    expect(files.filter((f) => /^app\.[0-9a-f]{16}\.js$/.test(f))).toEqual([result.app]);
    expect(files.filter((f) => /^capture\.[0-9a-f]{16}\.mjs$/.test(f))).toEqual([result.capture]);
  });

  it(`the loader is at most ${LOADER_BUDGET} bytes gzip`, () => {
    const size = gz("w.js");
    console.info(`w.js: ${size} B gzip`);
    expect(size).toBeLessThanOrEqual(LOADER_BUDGET);
  });

  it(`the bundle is at most ${APP_BUDGET / 1024} kB gzip`, () => {
    const size = gz(result.app);
    console.info(`${result.app}: ${(size / 1024).toFixed(2)} kB gzip`);
    expect(size).toBeLessThanOrEqual(APP_BUDGET);
  });

  it(`the capture chunk is at most ${CAPTURE_BUDGET / 1024} kB gzip`, () => {
    const size = gz(result.capture);
    console.info(`${result.capture}: ${size} B gzip`);
    expect(size).toBeLessThanOrEqual(CAPTURE_BUDGET);
  });

  it("the bundle names the chunk that exists; the name is its content hash", async () => {
    const app = readFileSync(join(out, result.app), "utf8");
    expect(new Set(app.match(/capture\.[0-9a-f]{16}\.mjs/g) ?? [])).toEqual(
      new Set([result.capture]),
    );
    const { createHash } = await import("node:crypto");
    const hash = createHash("sha256")
      .update(readFileSync(join(out, result.capture)))
      .digest("hex")
      .slice(0, 16);
    expect(result.capture).toBe(`capture.${hash}.mjs`);
  });

  it("the screenshot library stays out of the bundle; Preact and zod stay out of the chunk", () => {
    const app = readFileSync(join(out, result.app), "utf8");
    const chunk = readFileSync(join(out, result.capture), "utf8");
    // `foreignObject` is in Preact too; this class name is modern-screenshot's own.
    expect(app).not.toContain("background-clip--text");
    expect(chunk).toContain("background-clip--text");
    // Preact's options hooks and its component marker.
    expect(chunk).not.toMatch(/__H|__k|preact/);
    expect(chunk).not.toContain("Zod");
    // The lightbox's Remove lives in the chunk, not the bundle (owner, 2026-11-22).
    expect(chunk).toContain("Remove the screenshot?");
    expect(app).not.toContain("Remove the screenshot?");
    // An ES module whose exports the bundle calls.
    expect(chunk).toMatch(/export\s*\{/);
  });

  it("the loader names the bundle that exists; the name is its content hash", async () => {
    const loader = readFileSync(join(out, "w.js"), "utf8");
    const named = loader.match(/app\.[0-9a-f]{16}\.js/g) ?? [];
    expect(new Set(named)).toEqual(new Set([result.app]));
    const { createHash } = await import("node:crypto");
    const hash = createHash("sha256")
      .update(readFileSync(join(out, result.app)))
      .digest("hex")
      .slice(0, 16);
    expect(result.app).toBe(`app.${hash}.js`);
  });

  it("the bundle carries no zod", () => {
    expect(readFileSync(join(out, result.app), "utf8")).not.toContain("Zod");
  });

  it("the manifest reports the sizes", () => {
    const manifest = JSON.parse(readFileSync(join(out, "manifest.json"), "utf8"));
    expect(manifest).toEqual(result);
    expect(manifest.bytes.loader.gzip).toBe(gz("w.js"));
    expect(manifest.bytes.app.gzip).toBe(gz(result.app));
    expect(manifest.bytes.capture.gzip).toBe(gz(result.capture));
  });
});
