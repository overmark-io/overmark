import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

// Dashboard design §8 and §12: values from the API are text, never HTML; the dashboard never
// decides from a role name. Scans every source file except tests and the test helpers.

const root = import.meta.dirname;

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === "test" ? [] : sources(path);
    return /\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

const FORBIDDEN = [
  "dangerouslySetInnerHTML",
  "innerHTML",
  "outerHTML",
  "insertAdjacentHTML",
  "document.write",
  "eval(",
  "new Function",
  "srcdoc",
  "javascript:",
  // SA8 has no 'unsafe-inline' for styles (restyle design §2.4): no <style> elements, no style
  // strings; the React `style` prop (CSSOM) is the only way in.
  'createElement("style")',
  "createElement('style')",
  ".cssText",
  'setAttribute("style"',
];

// Packages and Radix parts that inject <style> elements (restyle design §2.2): never imported.
const FORBIDDEN_IMPORTS = [
  /from "sonner"/,
  /from "vaul"/,
  /from "@radix-ui\/react-select"/,
  /from "@radix-ui\/react-scroll-area"/,
  /\b(Select|ScrollArea) as \w+Primitive\b/,
  /import\s*\{[^}]*\b(Select|ScrollArea)\b[^}]*\}\s*from "radix-ui"/,
];

const ROLE_LITERALS = ['"owner"', '"moderator"', '"reporter"'];

describe("rendering safety scan", () => {
  const files = sources(root);

  it("finds the sources", () => {
    expect(files.length).toBeGreaterThan(30);
  });

  it.each(FORBIDDEN)("no %s in src", (needle) => {
    const hits = files
      .filter((f) => readFileSync(f, "utf8").includes(needle))
      .map((f) => relative(root, f));
    expect(hits).toEqual([]);
  });

  it("no style-injecting library or Radix part is imported (CSP, restyle design §2.4)", () => {
    const hits = files
      .filter((f) => FORBIDDEN_IMPORTS.some((r) => r.test(readFileSync(f, "utf8"))))
      .map((f) => relative(root, f));
    expect(hits).toEqual([]);
  });

  it("the shadcn sidebar writes no cookie (only the theme does)", () => {
    const hits = files
      .filter((f) => readFileSync(f, "utf8").includes("document.cookie ="))
      .map((f) => relative(root, f));
    expect(hits).toEqual(["lib/theme.ts"]);
  });

  it("no role names outside lib/roles.ts (capabilities decide, §12)", () => {
    const hits = files
      .filter((f) => !f.endsWith(join("lib", "roles.ts")))
      .filter((f) => {
        const text = readFileSync(f, "utf8");
        return ROLE_LITERALS.some((r) => text.includes(r));
      })
      .map((f) => relative(root, f));
    expect(hits).toEqual([]);
  });

  it("no console calls except the error boundary", () => {
    const hits = files
      .filter((f) => !f.endsWith(join("shell", "RouteStates.tsx")))
      .filter((f) => /\bconsole\.(log|info|warn|error|debug)\(/.test(readFileSync(f, "utf8")))
      .map((f) => relative(root, f));
    expect(hits).toEqual([]);
  });

  it("UI copy uses the typographic apostrophe (code review S10)", () => {
    // A straight apostrophe between letters in a string literal or JSX text, on a line that is
    // not a comment. Test files are not scanned (they type such text as user input too).
    const hits: string[] = [];
    for (const f of files) {
      readFileSync(f, "utf8")
        .split("\n")
        .forEach((line, i) => {
          const code = line.trim();
          if (/^(\/\/|\*|\/\*|\{\/\*)/.test(code)) return;
          if (/[A-Za-z]'[A-Za-z]/.test(code.replace(/\/\/.*$/, ""))) {
            hits.push(`${relative(root, f)}:${i + 1}`);
          }
        });
    }
    expect(hits).toEqual([]);
  });

  it("lucide icons are drawn at the widget's 1.5 px stroke (restyle design §12.4, visual S17)", () => {
    // Every lucide element names `strokeWidth={1.5}` itself or through a shared props object
    // (`{...icon}`), or is passed to IconButton, which sets it. The checkbox's check mark is the
    // one exception: a glyph inside a filled 16 px control, drawn heavier on purpose.
    const hits: string[] = [];
    for (const f of files) {
      const src = readFileSync(f, "utf8");
      const imp = /import\s*\{([^}]*)\}\s*from\s*"lucide-react"/.exec(src);
      if (!imp?.[1]) continue;
      const names = imp[1]
        .split(",")
        .map(
          (s) =>
            s
              .trim()
              .split(/\s+as\s+/)
              .pop() ?? "",
        )
        .filter((n) => /^[A-Z]/.test(n));
      for (const n of names) {
        for (const m of src.matchAll(new RegExp(`<${n}\\b([^>]*)>`, "g"))) {
          const attrs = m[1] ?? "";
          if (/strokeWidth=\{1\.5\}|\{\.\.\.icon\}/.test(attrs)) continue;
          if (f.endsWith(join("ui", "checkbox.tsx")) && /strokeWidth=\{2\.25\}/.test(attrs))
            continue;
          hits.push(`${relative(root, f)}: <${n}${attrs.slice(0, 40)}>`);
        }
      }
    }
    expect(hits).toEqual([]);
  });

  it("icons are 16 px in controls; 14 px only inside badges and meta lines (visual N3)", () => {
    const allowed = new Set([
      join("components", "field-message.tsx"),
      join("comments", "CommentRow.tsx"),
      join("comments", "Body.tsx"),
      join("comments", "Filters.tsx"),
    ]);
    const hits = files
      .filter((f) => /size=\{1[0-4]\}/.test(readFileSync(f, "utf8")))
      .map((f) => relative(root, f))
      .filter((f) => !allowed.has(f));
    expect(hits).toEqual([]);
  });

  it("no old hand-written component classes are left (restyle design §14 Part B)", () => {
    // A whole class token (bounded by a quote or a space), not a part of a utility like
    // `bg-mention-bg` or a variant like `group/entry`.
    const OLD =
      /className=\{?["'`][^"'`\n]*?(?<=["'` ])(btn|btn-[a-z]+|icon-btn|input|label|hint|field-error|check|chip|chip-[a-z]+|card|table|table-cards|note|note-[a-z]+|kbd|tabs?|tab-count|segment(ed)?|segment-count|skeleton|menu|menu-item|dialog|danger-zone|code-block|context-[a-z]+|comment-row[a-z-]*|thread-[a-z]+|mention|mention-[a-z]+|split(-[a-z]+)?|filter-[a-z]+|status-chip|cell-action|hit-y|picker-option|popover-panel|composer|entry(-[a-z]+)?|textarea)(?=["'` ])/;
    const hits = files
      .filter(
        (f) =>
          OLD.test(readFileSync(f, "utf8")) ||
          /<details\b|<summary\b/.test(readFileSync(f, "utf8")),
      )
      .map((f) => relative(root, f));
    expect(hits).toEqual([]);
    // And the old primitives and stylesheets are gone.
    expect(files.filter((f) => relative(root, f).startsWith(`ui${"/"}`))).toEqual([]);
  });

  it("no web storage of anything but the next path, current organization and public plan hint", () => {
    const hits = files
      .filter((f) => /\b(localStorage|sessionStorage)\.setItem\(/.test(readFileSync(f, "utf8")))
      .map((f) => relative(root, f))
      .sort();
    expect(hits).toEqual(["lib/current-org.ts", "lib/next.ts", "lib/plan-hint.ts"]);
  });
});
