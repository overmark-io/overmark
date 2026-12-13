import { cpSync, existsSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { defineConfig } from "tsdown";

const root = resolve(import.meta.dirname, "..", "..");
const out = resolve(import.meta.dirname, "dist");

// Copied next to the bundle; src/paths.ts documents this layout and resolves it at runtime.
const assets = [
  { from: join(root, "packages/db/migrations"), to: join(out, "migrations") },
  { from: join(root, "packages/widget/dist"), to: join(out, "public/widget") },
  { from: join(root, "apps/dashboard/dist"), to: join(out, "public/dashboard") },
];

export default defineConfig({
  entry: ["src/index.ts"],
  format: "esm",
  platform: "node",
  outDir: "dist",
  outExtensions: () => ({ js: ".js" }),
  // Bundle workspace packages; npm dependencies stay external and are installed in the image.
  deps: { alwaysBundle: [/^@overmark\//] },
  hooks: {
    "build:done": () => {
      for (const { from, to } of assets) {
        // Fail the build rather than ship an image that 404s on its own assets.
        if (!existsSync(from)) throw new Error(`Missing ${from}; build that package first.`);
        rmSync(to, { recursive: true, force: true });
        cpSync(from, to, { recursive: true });
      }
    },
  },
});
