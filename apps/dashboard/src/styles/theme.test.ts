import { readFileSync } from "node:fs";
import { join } from "node:path";
import { mark } from "@overmark/shared/brand";
import { dashboardCss } from "@overmark/shared/tokens";
import { describe, expect, it } from "vitest";
import { contrast, inSrgb } from "../lib/oklch";

// Every colour in theme.generated.css (from packages/shared/src/tokens.ts)
// is in sRGB, and the pairs the interface uses meet WCAG 2: 4.5:1 for text, 3:1 for non-text
// (edges, rings, markers), light and dark.

const css = readFileSync(join(import.meta.dirname, "theme.generated.css"), "utf8");

it("theme.generated.css is what packages/shared/src/tokens.ts generates (no hand edits)", () => {
  expect(css).toBe(dashboardCss());
});

it("the favicon uses the shared mark without inline styles", () => {
  const svg = readFileSync(join(import.meta.dirname, "../../public/favicon.svg"), "utf8");
  expect(svg).toContain(`d="${mark.ring}"`);
  expect(svg).toContain(`d="${mark.pin}"`);
  expect(svg).not.toMatch(/<style|\sstyle=/);
});

function block(selector: string): Record<string, string> {
  const start = css.indexOf(`${selector} {`);
  if (start < 0) throw new Error(`no ${selector} block`);
  const body = css.slice(start, css.indexOf("}", start));
  const out: Record<string, string> = {};
  for (const m of body.matchAll(/--([a-z0-9-]+):\s*([^;]+);/g))
    out[m[1] as string] = m[2] as string;
  return out;
}

const light = block(":root");
const dark = { ...light, ...block(':root[data-theme="dark"]') };

function resolve(vars: Record<string, string>, name: string): string {
  let v = vars[name];
  for (let i = 0; v?.startsWith("var(") && i < 5; i++) v = vars[v.slice(6, -1)];
  if (!v) throw new Error(`--${name} is not set`);
  return v;
}

const TEXT: [string, string][] = [
  ["foreground", "background"],
  ["foreground", "canvas"],
  ["foreground", "muted"],
  ["foreground", "accent"],
  ["foreground", "popover"],
  ["foreground", "sidebar-accent"],
  ["foreground", "warn-soft"],
  ["muted-foreground", "background"],
  ["muted-foreground", "canvas"],
  ["muted-foreground", "muted"],
  ["muted-foreground", "accent"],
  ["muted-foreground", "sidebar-accent"],
  ["faint", "background"],
  ["primary-foreground", "primary"],
  ["primary-foreground", "primary-hover"],
  ["primary", "background"],
  ["primary", "canvas"],
  ["primary", "brand-soft"],
  ["primary", "accent"],
  ["primary", "popover"],
  ["destructive", "background"],
  ["destructive", "danger-soft"],
  ["destructive-foreground", "destructive"],
  ["mention", "mention-bg"],
  ["on-status", "status-progress"],
  ["on-status", "status-resolved"],
  ["ok", "background"],
  ["ok", "ok-soft"],
  ["warn-strong", "warn-soft"],
  // The Resolve button: green label on its soft green fill.
  ["resolve-foreground", "resolve"],
  // Overmark blue: links, unread, info notices.
  ["brand", "background"],
  ["brand", "canvas"],
  ["brand", "brand-soft"],
  ["brand", "accent"],
  ["brand", "popover"],
  ["foreground", "brand-soft"],
  ["foreground", "danger-soft"],
  ["foreground", "ok-soft"],
  ["avatar-fg-1", "avatar-1"],
  ["avatar-fg-2", "avatar-2"],
  ["avatar-fg-3", "avatar-3"],
  ["avatar-fg-4", "avatar-4"],
  ["avatar-fg-5", "avatar-5"],
  ["avatar-fg-6", "avatar-6"],
];

// Field borders (`input`) are soft on purpose, about 1.5:1 (owner 2026-12-13): a field is
// found by its label, placeholder and fill, and hover and focus draw a full-strength edge.
const NON_TEXT: [string, string][] = [
  ["signal", "background"],
  ["ring", "background"],
  ["ring", "canvas"],
  ["ring", "popover"],
  ["ring", "accent"],
  ["unread", "background"],
  ["unread", "accent"],
  ["status-progress", "background"],
  ["status-resolved", "background"],
  ["faint", "muted"],
  // The ink button's edge on the panel; the open marker (orange) on the page.
  ["primary", "background"],
  ["status-open", "background"],
  // Choice cards: the selected ring and filled dot in ink, on the accent fill (review B1).
  ["primary", "accent"],
];

describe.each([
  ["light", light],
  ["dark", dark],
])("theme (%s)", (_, vars) => {
  it("every oklch() value is inside sRGB", () => {
    const out = Object.entries(vars)
      .filter(([, v]) => v.startsWith("oklch(") && !v.includes("/"))
      .filter(([, v]) => !inSrgb(v))
      .map(([k]) => k);
    expect(out).toEqual([]);
  });

  it.each(TEXT)("text: %s on %s ≥ 4.5", (fg, bg) => {
    expect(contrast(resolve(vars, fg), resolve(vars, bg))).toBeGreaterThanOrEqual(4.5);
  });

  it.each(NON_TEXT)("non-text: %s on %s ≥ 3", (fg, bg) => {
    expect(contrast(resolve(vars, fg), resolve(vars, bg))).toBeGreaterThanOrEqual(3);
  });

  // Open pins and the widget's open glyph carry their number in the light ink in both themes
  // (WIDGET_PIN_MAP `pin-ink`), so the number is text on the orange.
  it("text: the light ink on status-open ≥ 4.5", () => {
    expect(
      contrast(resolve(light, "foreground"), resolve(vars, "status-open")),
    ).toBeGreaterThanOrEqual(4.5);
  });

  it("the system-dark block equals the explicit dark block", () => {
    const sys = css.slice(css.indexOf("@media (prefers-color-scheme: dark)"));
    for (const [k, v] of Object.entries(block(':root[data-theme="dark"]'))) {
      expect(sys).toContain(`--${k}: ${v};`);
    }
  });
});
