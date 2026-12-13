import { z } from "zod";

// Per-project settings stored in `project.settings` (design §7.1). The stored JSON may be
// partial; parsing fills in every default.

export const HOTKEY_PATTERN = /^(?:(?:Ctrl|Alt|Shift|Meta)\+){1,3}[A-Z0-9]$/;

export const projectSettingsSchema = z.object({
  triggers: z
    .object({
      hotkey: z
        .object({
          enabled: z.boolean().default(true),
          combo: z.string().regex(HOTKEY_PATTERN).default("Alt+Shift+O"),
        })
        .prefault({}),
      /** An invite link opens the toolbar. */
      inviteLink: z.boolean().default(true),
      /** Returning invited people get the toolbar. */
      storedSession: z.boolean().default(true),
      /** `[data-overmark-open]` and links to `#overmark`. */
      element: z.boolean().default(true),
      floatingButton: z.boolean().default(false),
      /** `window.Overmark.open()` / `close()`. */
      jsApi: z.boolean().default(true),
    })
    .prefault({}),
  access: z
    .object({
      whoCanComment: z.enum(["invited", "anyone"]).default("invited"),
      /** Only read when `whoCanComment = "anyone"`; the provider comes later. */
      captcha: z.boolean().default(false),
    })
    .prefault({}),
  reporterVisibility: z.enum(["all", "own"]).nullable().default(null),
  /** What the widget captures with a comment (screenshots design §3.1, §4.7). */
  capture: z
    .object({
      screenshots: z.boolean().default(true),
      console: z.boolean().default(true),
      /** Mask every form field's value in screenshots (passwords are always masked). */
      maskInputs: z.boolean().default(true),
    })
    .prefault({}),
});

export type ProjectSettings = z.infer<typeof projectSettingsSchema>;

/** A partial settings object, as `PATCH` takes it: any subset of fields at any depth. */
export const projectSettingsPatchSchema = z
  .object({
    triggers: z
      .object({
        hotkey: z.object({ enabled: z.boolean(), combo: z.string() }).partial().strict(),
        inviteLink: z.boolean(),
        storedSession: z.boolean(),
        element: z.boolean(),
        floatingButton: z.boolean(),
        jsApi: z.boolean(),
      })
      .partial()
      .strict(),
    access: z
      .object({ whoCanComment: z.enum(["invited", "anyone"]), captcha: z.boolean() })
      .partial()
      .strict(),
    reporterVisibility: z.enum(["all", "own"]).nullable(),
    capture: z
      .object({ screenshots: z.boolean(), console: z.boolean(), maskInputs: z.boolean() })
      .partial()
      .strict(),
  })
  .partial()
  .strict();

export type ProjectSettingsPatch = z.infer<typeof projectSettingsPatchSchema>;

/** Stored JSON with every default filled in. Unknown or invalid stored values fall back. */
export function parseProjectSettings(stored: unknown): ProjectSettings {
  const result = projectSettingsSchema.safeParse(stored ?? {});
  return result.success ? result.data : projectSettingsSchema.parse({});
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Deep-merges `patch` over `base`: objects merge key by key, everything else replaces. */
export function deepMerge(base: unknown, patch: unknown): unknown {
  if (!isPlainObject(base) || !isPlainObject(patch)) return patch === undefined ? base : patch;
  const out: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue;
    out[key] = deepMerge(base[key], value);
  }
  return out;
}

/** `PATCH` semantics: merge the partial body over the stored value, then parse the whole. */
export function mergeProjectSettings(stored: unknown, patch: ProjectSettingsPatch) {
  return projectSettingsSchema.safeParse(deepMerge(parseProjectSettings(stored), patch));
}

/** null → "all" when only invited people comment, "own" when anyone may. */
export function resolveReporterVisibility(s: ProjectSettings): "all" | "own" {
  if (s.reporterVisibility) return s.reporterVisibility;
  return s.access.whoCanComment === "invited" ? "all" : "own";
}
