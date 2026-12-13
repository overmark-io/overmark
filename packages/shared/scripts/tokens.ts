import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { dashboardCss, GENERATED, widgetCss } from "../src/tokens.ts";

// Writes the dashboard's and the widget's colour files from the one palette (restyle design
// §12). Both builds run it first; a file is only rewritten when its content changes, so watchers
// and Vite's cache are not disturbed.

const root = join(import.meta.dirname, "../../..");

export function writeTokens(): string[] {
  const written: string[] = [];
  for (const [file, css] of [
    [GENERATED.dashboard, dashboardCss()],
    [GENERATED.widget, widgetCss()],
  ] as const) {
    const path = join(root, file);
    let current = "";
    try {
      current = readFileSync(path, "utf8");
    } catch {}
    if (current !== css) {
      writeFileSync(path, css);
      written.push(file);
    }
  }
  return written;
}

if (import.meta.main) {
  const written = writeTokens();
  if (written.length) console.log(`tokens: wrote ${written.join(", ")}`);
}
