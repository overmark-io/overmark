import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

// Widget design §9: forbidden constructs in the widget's sources (tests excluded).

const SRC = import.meta.dirname;
const FORBIDDEN = [
  "innerHTML",
  "outerHTML",
  "insertAdjacentHTML",
  "dangerouslySetInnerHTML",
  "document.write",
  "srcdoc",
  "eval(",
  "new Function",
  'setAttribute("style"',
  ".cssText",
  "javascript:",
  'style="',
];

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === "test" ? [] : files(path);
    if (/\.test\.tsx?$/.test(name)) return [];
    return /\.(ts|tsx|css)$/.test(name) ? [path] : [];
  });
}

describe("rendering safety scan", () => {
  const sources = files(SRC);

  it("covers the widget's sources", () => {
    expect(sources.length).toBeGreaterThan(20);
    expect(sources.some((f) => f.endsWith("loader/index.ts"))).toBe(true);
  });

  it.each(FORBIDDEN)("no %s", (needle) => {
    const hits = sources
      .filter((f) => readFileSync(f, "utf8").includes(needle))
      .map((f) => relative(SRC, f));
    expect(hits).toEqual([]);
  });

  it("no for…in loops", () => {
    const hits = sources
      .filter((f) => /\bfor\s*\([^)]*\bin\b/.test(readFileSync(f, "utf8")))
      .map((f) => relative(SRC, f));
    expect(hits).toEqual([]);
  });

  it("no rem units in the styles (pages set html { font-size: 62.5% })", () => {
    const hits = sources.filter(
      (f) => f.endsWith(".css") && /\d(\.\d+)?rem\b/.test(readFileSync(f, "utf8")),
    );
    expect(hits).toEqual([]);
  });

  it("UI copy uses the typographic apostrophe (code review S10)", () => {
    // A straight apostrophe between letters on a line that is not a comment.
    const hits: string[] = [];
    for (const f of sources.filter((f) => !f.endsWith(".css"))) {
      readFileSync(f, "utf8")
        .split("\n")
        .forEach((line, i) => {
          const code = line.trim();
          if (/^(\/\/|\*|\/\*|\{\/\*)/.test(code)) return;
          if (/[A-Za-z]'[A-Za-z]/.test(code.replace(/\/\/.*$/, ""))) {
            hits.push(`${relative(SRC, f)}:${i + 1}`);
          }
        });
    }
    expect(hits).toEqual([]);
  });

  it("zod is never imported by the widget's sources", () => {
    const hits = sources.filter((f) =>
      /from "zod"|from "@overmark\/shared"(?!;?\s*$)/m.test(
        readFileSync(f, "utf8").replace(/import type[^;]+;/g, ""),
      ),
    );
    expect(hits.map((f) => relative(SRC, f))).toEqual([]);
  });
});
