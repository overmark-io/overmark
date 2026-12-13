import { readFileSync } from "node:fs";
import { join } from "node:path";
import { shape, widgetCss } from "@overmark/shared/tokens";
import { describe, expect, it } from "vitest";

// Restyle design §12: the widget's colours are generated from packages/shared/src/tokens.ts, the
// dashboard's source too. Run `node packages/shared/scripts/tokens.ts` after changing the
// palette; a hand edit of the generated file fails here.

const read = (name: string) => readFileSync(join(import.meta.dirname, name), "utf8");

describe("widget tokens", () => {
  it("tokens.generated.css is what tokens.ts generates", () => {
    expect(read("tokens.generated.css")).toBe(widgetCss());
  });

  it("no colour literal outside the generated file: hex, rgb() and hsl() are gone", () => {
    for (const f of [
      "base",
      "card",
      "composer",
      "controls",
      "panel",
      "pick",
      "pins",
      "thread",
      "toolbar",
      "tokens",
    ]) {
      const css = read(`${f}.css`).replace(/\/\*[\s\S]*?\*\//g, "");
      expect([f, css.match(/#[0-9a-f]{3,8}\b|\brgba?\(|\bhsla?\(/gi)]).toEqual([f, null]);
    }
  });

  it("the capture chunk's sheet uses the tokens too (screenshots design §7.2)", () => {
    const css = read("../../capture/viewer.css").replace(/\/\*[\s\S]*?\*\//g, "");
    expect(css.match(/#[0-9a-f]{3,8}\b|\brgba?\(|\bhsla?\(|\boklch\(/gi)).toBeNull();
    expect(css).toContain("var(--om-");
  });
  // The widget keeps literal px radii (a var() per rule costs bytes), but every one is a
  // dashboard `shape` value, 9999px or 50%. The pin teardrops keep their sharp corner, checked
  // exactly.
  it("every border-radius is a shape value, 9999px or 50%; teardrops are exact", () => {
    const allowed = new Set([...Object.values(shape), "9999px", "50%", "0"]);
    const teardrops: Record<string, string> = {
      ".pin-face": "50% 50% 50% 4px",
      ".launcher": "50% 50% 50% 6px",
      ".glyph": "10px 10px 10px 4px",
      ".sk-glyph": "10px 10px 10px 4px",
    };
    const files = [
      ...["base", "card", "composer", "controls", "panel", "pick", "pins", "thread", "toolbar"].map(
        (f) => `${f}.css`,
      ),
      "../../capture/viewer.css",
    ];
    let seen = 0;
    for (const f of files) {
      const css = read(f).replace(/\/\*[\s\S]*?\*\//g, "");
      for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
        const selector = (m[1] ?? "").trim().split("\n").at(-1)?.trim() ?? "";
        for (const d of (m[2] ?? "").matchAll(/border(?:-[a-z]+)*-radius:\s*([^;]+);/g)) {
          const value = (d[1] ?? "").trim();
          seen++;
          if (selector in teardrops)
            expect([f, selector, value]).toEqual([f, selector, teardrops[selector]]);
          else
            expect([f, selector, value.split(/\s+/).filter((v) => !allowed.has(v))]).toEqual([
              f,
              selector,
              [],
            ]);
        }
      }
    }
    expect(seen).toBeGreaterThan(40);
  });
});
