import { threadOnSiteUrl } from "@overmark/shared/thread-link";
import { siteOrigin } from "./snippet";

// "Open on site" (dashboard design §6.3): the comment's page with the thread fragment the
// widget's loader reads (SA9). The logic is shared with the notification emails' "View on site"
// (`@overmark/shared/thread-link`, notifications design §5.2). Null: no button.

/** The thread link for `url`, on `origin` instead of its own when given. */
export const openOnSiteUrl = threadOnSiteUrl;

/**
 * The project's first allowed domain as an origin to open on, when it differs from where the
 * comment was written (the split menu's "Open on: <origin>"); null otherwise or for wildcards.
 */
export function alternateOrigin(
  allowedDomains: readonly string[],
  writtenOn: string,
): string | null {
  const first = allowedDomains[0];
  if (!first || first.includes("*")) return null;
  let origin: string;
  try {
    origin = new URL(siteOrigin(first)).origin;
  } catch {
    return null;
  }
  return origin === writtenOn ? null : origin;
}

/** The host of an origin for display ("shop.example.com"); the input itself when unparsable. */
export function hostOf(origin: string): string {
  try {
    return new URL(origin).host;
  } catch {
    return origin;
  }
}
