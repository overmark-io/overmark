import "./zod-jitless";
import {
  createApiKeyBody,
  createInviteBody,
  createProjectBody,
  createWebhookBody,
  instanceUserLookupBody,
  updateOrganizationBody,
  updateProjectBody,
  updateWebhookBody,
} from "@overmark/shared";
import type { z } from "zod";
import type { Issue, SchemaLike } from "./form";

// The server's own request schemas (dashboard design §2.5) for the settings screens, so the
// dashboard refuses exactly what the server refuses, with the dashboard's words per field
// (§9.10). Only lazily loaded settings chunks import this module.

/** Runs `schema` and replaces each issue's message by the text for its first path key. */
export function worded<T>(
  schema: { safeParse(v: unknown): z.ZodSafeParseResult<T> },
  messages: Record<string, string>,
  fallback = "Check this field.",
): SchemaLike<T> {
  return {
    safeParse(value) {
      const result = schema.safeParse(value);
      if (result.success) return { success: true, data: result.data };
      const issues: Issue[] = result.error.issues.map((i) => ({
        path: i.path,
        message: messages[String(i.path[0] ?? "")] ?? fallback,
      }));
      return { success: false, error: { issues } };
    },
  };
}

const NAME = "Use one line of 1 to 80 characters.";

export const orgNameSchema = worded(updateOrganizationBody.required({ name: true, slug: true }), {
  name: NAME,
  slug: "Use lower-case letters, digits and dashes, like acme-studio.",
});

export const projectCreateSchema = worded(createProjectBody, {
  name: NAME,
  allowedDomains: "Use a host like shop.example.com.",
});

export const projectNameSchema = worded(updateProjectBody.required({ name: true }), {
  name: NAME,
});

export const apiKeySchema = worded(createApiKeyBody, {
  name: "Use one line of 1 to 32 characters.",
  projectIds: "Pick at least one project.",
  expiresInDays: "Pick an expiry.",
});

export const lookupSchema = worded(instanceUserLookupBody, {
  email: "Enter an email address like name@example.com",
});

/** A webhook URL the dashboard can check itself: http(s), no user or password, no fragment. */
const looksLikeWebhookUrl = (raw: string) => {
  try {
    const u = new URL(raw.trim());
    return (
      (u.protocol === "https:" || u.protocol === "http:") && !u.username && !u.password && !u.hash
    );
  } catch {
    return false;
  }
};

const WEBHOOK_TEXT = {
  url: "Enter a full address like https://hooks.example.com/overmark.",
  description: "Use one line of up to 100 characters.",
  events: "Pick at least one event.",
};

/** An empty description field means none: create leaves it out, edit clears it (null). */
const withDescription = <T>(schema: SchemaLike<T>, empty: undefined | null): SchemaLike<T> => ({
  safeParse(value) {
    const v = value as { description?: unknown };
    if (typeof v.description === "string" && v.description.trim() === "") {
      return schema.safeParse({ ...v, description: empty });
    }
    return schema.safeParse(value);
  },
});

/** Create and edit: the server's schema, plus a URL shape check (the server checks the rest). */
export const webhookSchema = withDescription(
  worded(
    createWebhookBody.refine((b) => looksLikeWebhookUrl(b.url), { path: ["url"] }),
    WEBHOOK_TEXT,
  ),
  undefined,
);

export const webhookEditSchema = withDescription(
  worded(
    updateWebhookBody.refine((b) => b.url === undefined || looksLikeWebhookUrl(b.url), {
      path: ["url"],
    }),
    WEBHOOK_TEXT,
  ),
  null,
);

// Webhook events come from the zod module of shared; re-exported here so zod-jitless loads first.
export { WEBHOOK_DEFAULT_EVENTS, WEBHOOK_EVENTS } from "@overmark/shared";
export { createInviteBody, updateProjectBody };
