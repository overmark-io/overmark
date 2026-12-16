// The palette: the one source of truth for the dashboard's and
// the widget's colours, light and dark, plus the dashboard's shape and motion values.
// `packages/shared/scripts/tokens.ts` writes `apps/dashboard/src/styles/theme.generated.css` and
// `packages/widget/src/ui/styles/tokens.generated.css` from it before either build;
// `tokens.test.ts` fails when a committed file differs from what this module generates, so the
// generated files are never edited by hand. Zod-free: the widget's build reads it too.
// Neutrals are zinc-tinted (hue 286, chroma ≤ 0.008) and opaque, so the contrast tests can read
// them; alpha lives only in shadows and the backdrop. Ink is the primary, Overmark blue (`brand`)
// marks links, focus, unread and info. Open comments (pins, glyphs, the Open marker) are orange,
// `statusOpen`, with the light foreground's ink for numbers in both themes. `resolve*` is the
// Resolve button's soft green on the resolved hue; its hover mixes in 12 % of the foreground.

/**
 * Decorative survey marks only, never a status or a text colour: open pins and the Open status
 * use the palette's `statusOpen`, tuned from this hue for contrast.
 */
export const signal = "oklch(0.677 0.208 39)";

/** Light primary in sRGB for email clients and colour inputs that require hex. */
export const inkHex = "#1F1F21";

const light = {
  background: "oklch(1 0 0)",
  foreground: "oklch(0.24 0.004 286)",
  popover: "oklch(1 0 0)",
  primary: "oklch(0.24 0.004 286)",
  primaryForeground: "oklch(1 0 0)",
  primaryHover: "oklch(0.35 0.005 286)",
  secondary: "oklch(0.967 0.002 286)",
  muted: "oklch(0.967 0.002 286)",
  mutedForeground: "oklch(0.5 0.005 286)",
  accent: "oklch(0.94 0.002 286)",
  destructive: "oklch(0.541 0.188 34)",
  destructiveForeground: "oklch(1 0 0)",
  border: "oklch(0.94 0.002 286)",
  input: "oklch(0.86 0.004 286)",
  ring: "oklch(0.556 0.172 259)",
  sidebar: "oklch(0.979 0.002 286)",
  sidebarAccent: "oklch(0.94 0.002 286)",
  canvas: "oklch(0.979 0.002 286)",
  faint: "oklch(0.557 0.005 286)",
  brand: "oklch(0.503 0.169 259)",
  brandHover: "oklch(0.45 0.16 259)",
  unread: "oklch(0.503 0.169 259)",
  mention: "oklch(0.488 0.151 38)",
  mentionBg: "oklch(0.959 0.018 43)",
  statusOpen: "oklch(0.677 0.208 39)",
  statusProgress: "oklch(0.536 0.128 58)",
  statusResolved: "oklch(0.513 0.12 154)",
  onStatus: "oklch(1 0 0)",
  ok: "oklch(0.513 0.12 154)",
  okSoft: "oklch(0.96 0.02 160)",
  resolve: "oklch(0.965 0.03 154)",
  resolveForeground: "oklch(0.44 0.11 154)",
  warn: "oklch(0.515 0.123 58)",
  warnStrong: "oklch(0.475 0.113 58)",
  warnSoft: "oklch(0.964 0.022 70)",
  dangerSoft: "oklch(0.956 0.019 26)",
  brandSoft: "oklch(0.953 0.018 258)",
  backdrop: "oklch(0.24 0.004 286 / 0.24)",
  avatar1: "oklch(0.95 0.022 255)",
  avatarFg1: "oklch(0.45 0.09 255)",
  avatar2: "oklch(0.95 0.022 150)",
  avatarFg2: "oklch(0.45 0.09 150)",
  avatar3: "oklch(0.95 0.022 75)",
  avatarFg3: "oklch(0.45 0.09 75)",
  avatar4: "oklch(0.95 0.022 350)",
  avatarFg4: "oklch(0.45 0.09 350)",
  avatar5: "oklch(0.95 0.022 300)",
  avatarFg5: "oklch(0.45 0.09 300)",
  avatar6: "oklch(0.95 0.022 190)",
  avatarFg6: "oklch(0.45 0.07 190)",
  shadow1:
    "0 0 0 0.5px oklch(0 0 0 / 0.07), 0 1px 1px -1px oklch(0 0 0 / 0.1), 0 1px 2px oklch(0 0 0 / 0.05)",
  shadow2:
    "0 0 0 0.5px oklch(0 0 0 / 0.08), 0 8px 24px -6px oklch(0 0 0 / 0.14), 0 2px 6px -2px oklch(0 0 0 / 0.06)",
};

export type Theme = typeof light;

const dark: Theme = {
  background: "oklch(0.192 0.004 286)",
  foreground: "oklch(0.932 0.003 286)",
  popover: "oklch(0.241 0.006 286)",
  primary: "oklch(0.932 0.003 286)",
  primaryForeground: "oklch(0.201 0.004 286)",
  primaryHover: "oklch(1 0 0)",
  secondary: "oklch(0.223 0.006 286)",
  muted: "oklch(0.223 0.006 286)",
  mutedForeground: "oklch(0.705 0.006 286)",
  accent: "oklch(0.257 0.006 286)",
  destructive: "oklch(0.758 0.145 29)",
  destructiveForeground: "oklch(0.201 0.004 286)",
  border: "oklch(0.287 0.007 286)",
  input: "oklch(0.335 0.007 286)",
  ring: "oklch(0.685 0.166 261)",
  sidebar: "oklch(0.165 0.004 286)",
  sidebarAccent: "oklch(0.235 0.006 286)",
  canvas: "oklch(0.165 0.004 286)",
  faint: "oklch(0.635 0.006 286)",
  brand: "oklch(0.72 0.135 257)",
  brandHover: "oklch(0.78 0.11 257)",
  unread: "oklch(0.72 0.135 257)",
  mention: "oklch(0.806 0.112 34)",
  mentionBg: "oklch(0.271 0.028 37)",
  statusOpen: "oklch(0.75 0.15 39)",
  statusProgress: "oklch(0.823 0.136 68)",
  statusResolved: "oklch(0.789 0.106 157)",
  onStatus: "oklch(0.201 0.004 286)",
  ok: "oklch(0.789 0.106 157)",
  okSoft: "oklch(0.262 0.03 158)",
  resolve: "oklch(0.29 0.055 157)",
  resolveForeground: "oklch(0.789 0.106 157)",
  warn: "oklch(0.823 0.136 68)",
  warnStrong: "oklch(0.823 0.136 68)",
  warnSoft: "oklch(0.265 0.028 71)",
  dangerSoft: "oklch(0.267 0.03 26)",
  brandSoft: "oklch(0.267 0.038 258)",
  backdrop: "oklch(0 0 0 / 0.6)",
  avatar1: "oklch(0.3 0.04 255)",
  avatarFg1: "oklch(0.84 0.07 255)",
  avatar2: "oklch(0.3 0.04 150)",
  avatarFg2: "oklch(0.84 0.07 150)",
  avatar3: "oklch(0.3 0.04 75)",
  avatarFg3: "oklch(0.84 0.07 75)",
  avatar4: "oklch(0.3 0.04 350)",
  avatarFg4: "oklch(0.84 0.07 350)",
  avatar5: "oklch(0.3 0.04 300)",
  avatarFg5: "oklch(0.84 0.07 300)",
  avatar6: "oklch(0.3 0.04 190)",
  avatarFg6: "oklch(0.84 0.07 190)",
  shadow1: "0 0 0 0.5px oklch(1 0 0 / 0.1), 0 1px 2px oklch(0 0 0 / 0.4)",
  shadow2: "0 0 0 0.5px oklch(1 0 0 / 0.12), 0 12px 32px -8px oklch(0 0 0 / 0.6)",
};

export const palette = { light, dark } as const;

/**
 * Shape and motion, the dashboard's only: the widget keeps literal radii
 * (a `var()` per rule costs bytes it does not have).
 */
export const shape = { sm: "5px", md: "7px", lg: "10px", panel: "12px", full: "9999px" } as const;

export const motion = {
  "ease-out": "cubic-bezier(0.22, 1, 0.36, 1)",
  "ease-in": "cubic-bezier(0.4, 0, 1, 1)",
  "dur-1": "140ms",
  "dur-2": "160ms",
  "dur-3": "220ms",
  "dur-out": "130ms",
} as const;

const kebab = (key: string) => key.replace(/[A-Z0-9]+/g, (m) => `-${m.toLowerCase()}`);

const HEADER = (consumer: string) =>
  `/* Generated from packages/shared/src/tokens.ts by packages/shared/scripts/tokens.ts: do not edit.\n   ${consumer} */\n`;

const decls = (pairs: [string, string][], indent: string) =>
  pairs.map(([k, v]) => `${indent}--${k}: ${v};\n`).join("");

/** Fixed values and aliases, declared once in the light block. */
const DASHBOARD_ALIASES: [string, string][] = [
  ["signal", signal],
  ["card", "var(--background)"],
  ["card-foreground", "var(--foreground)"],
  ["popover-foreground", "var(--foreground)"],
  ["secondary-foreground", "var(--foreground)"],
  ["accent-foreground", "var(--foreground)"],
  ["sidebar-foreground", "var(--foreground)"],
  ["sidebar-primary", "var(--primary)"],
  ["sidebar-primary-foreground", "var(--primary-foreground)"],
  ["sidebar-accent-foreground", "var(--foreground)"],
  ["sidebar-border", "var(--border)"],
  ["sidebar-ring", "var(--ring)"],
];

/** Shape and motion as custom properties (`--shape-md`, `--ease-out`, `--dur-1`…). */
const SHAPE_MOTION: [string, string][] = [
  ...Object.entries(shape).map(([k, v]) => [`shape-${k}`, v] as [string, string]),
  ...Object.entries(motion),
];

/**
 * The dashboard's blocks: light with shape and motion, dark by system,
 * dark by cookie.
 */
export function dashboardCss(): string {
  const own = (t: Theme) => Object.entries(t).map(([k, v]) => [kebab(k), v] as [string, string]);
  const darkBody = `    color-scheme: dark;\n${decls(own(dark), "    ")}`;
  return [
    HEADER("Imported by theme.css; the pairs are checked by theme.test.ts."),
    `:root {\n  color-scheme: light;\n${decls([...own(light), ...DASHBOARD_ALIASES, ...SHAPE_MOTION], "  ")}}\n`,
    `\n@media (prefers-color-scheme: dark) {\n  :root:not([data-theme="light"]) {\n${darkBody}  }\n}\n`,
    `\n:root[data-theme="dark"] {\n${darkBody.replace(/^ {2}/gm, "")}}\n`,
  ].join("");
}

/**
 * The widget's `--om-…` names (widget design §10.1) mapped onto the palette, following the
 * theme. Status glyphs, counts and the unread dot inside the widget's surfaces use the same
 * values as the dashboard's markers and rows.
 */
export const WIDGET_MAP: [string, keyof Theme][] = [
  ["bg", "background"],
  ["bg-2", "muted"],
  ["bg-3", "accent"],
  ["fg", "foreground"],
  ["fg-2", "mutedForeground"],
  ["fg-3", "faint"],
  ["line", "border"],
  ["field", "input"],
  ["focus", "ring"],
  ["accent", "primary"],
  ["accent-hover", "primaryHover"],
  ["on-accent", "primaryForeground"],
  ["danger", "destructive"],
  ["on-danger", "destructiveForeground"],
  ["resolve", "resolve"],
  ["on-resolve", "resolveForeground"],
  ["warn", "warn"],
  ["ok", "ok"],
  ["unread", "unread"],
  ["mention", "mention"],
  ["mention-bg", "mentionBg"],
  ["status-open", "statusOpen"],
  ["status-progress", "statusProgress"],
  ["status-resolved", "statusResolved"],
  ["status-pending", "mutedForeground"],
  ["status-failed", "destructive"],
  ["on-status", "onStatus"],
  ["shadow-2", "shadow2"],
];

/**
 * Pins, cluster badges and their unread dot sit on the customer's page, not on a widget
 * surface, and the page's colours are unknown: they keep the light palette's saturated fills in
 * both themes, ink (`pin-ink`) numbers on the orange open pin and white glyphs on the others (a
 * white ring and a drop separate them from any page).
 */
export const WIDGET_PIN_MAP: [string, keyof Theme][] = [
  ["pin-open", "statusOpen"],
  ["pin-progress", "statusProgress"],
  ["pin-resolved", "statusResolved"],
  ["pin-pending", "mutedForeground"],
  ["pin-failed", "destructive"],
  ["pin-unread", "unread"],
  ["pin-ink", "foreground"],
];

/**
 * The widget's colour blocks, declared on `.root` inside the shadow root (widget design §3.2):
 * light (with the pins' fixed values), dark from the page's preference unless the tag says
 * light, dark from the tag.
 */
export function widgetCss(): string {
  const om = (t: Theme, map: [string, keyof Theme][]) =>
    map.map(([k, src]) => [`om-${k}`, t[src]] as [string, string]);
  const darkBody = `    color-scheme: dark;\n${decls(om(dark, WIDGET_MAP), "    ")}`;
  return [
    HEADER("Imported by index.css after tokens.css."),
    `.root {\n${decls([...om(light, WIDGET_MAP), ...om(light, WIDGET_PIN_MAP), ["om-signal", signal]], "  ")}}\n`,
    `\n@media (prefers-color-scheme: dark) {\n  :host(:not([data-theme="light"])) .root {\n${darkBody}  }\n}\n`,
    `\n:host([data-theme="dark"]) .root {\n${darkBody.replace(/^ {2}/gm, "")}}\n`,
  ].join("");
}

/** Where the generated files live, relative to the repository root. */
export const GENERATED = {
  dashboard: "apps/dashboard/src/styles/theme.generated.css",
  widget: "packages/widget/src/ui/styles/tokens.generated.css",
} as const;
