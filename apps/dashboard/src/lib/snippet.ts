import type { ProjectSettings } from "@overmark/shared/types";

// The install snippet (dashboard design §5.4, widget design §1.4). Built from the project's
// public key, its trigger settings and the dashboard's own origin; the hints only decide what
// the loader listens for before the bundle has the project's settings.

export const DEFAULT_HOTKEY = "Alt+Shift+O";

export function buildSnippet(
  origin: string,
  publicKey: string,
  triggers: Pick<ProjectSettings["triggers"], "hotkey" | "floatingButton">,
): string {
  let tag = `<script src="${origin}/w.js" data-project="${publicKey}"`;
  if (!triggers.hotkey.enabled) tag += ' data-hotkey="off"';
  else if (triggers.hotkey.combo !== DEFAULT_HOTKEY) {
    tag += ` data-hotkey="${triggers.hotkey.combo}"`;
  }
  if (triggers.floatingButton) tag += " data-button";
  return `${tag} async></script>`;
}

/** The address the check field starts with: the first allowed domain as an https origin. */
export function defaultSiteAddress(allowedDomains: readonly string[]): string {
  const first = allowedDomains[0];
  if (!first) return "";
  return `${siteOrigin(first)}`;
}

const LOOPBACK = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/;

/**
 * The origin an allowed-domain entry most likely names: its own scheme when it has one; http
 * for the loopback hosts (local work); https otherwise. A `*.` wildcard becomes the apex.
 */
export function siteOrigin(entry: string): string {
  const withScheme = /^https?:\/\//.test(entry)
    ? entry
    : LOOPBACK.test(entry)
      ? `http://${entry}`
      : `https://${entry}`;
  return withScheme.replace("://*.", "://");
}

/**
 * The allowed-domain entry that admits `origin` (the check's "Add it"): the host for https on
 * 443, `http://host:port` (or `https://host:port`) otherwise. Null for anything but http(s).
 */
export function entryForOrigin(origin: string): string | null {
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  const host = url.hostname.toLowerCase();
  if (url.protocol === "https:" && (url.port === "" || url.port === "443")) return host;
  return `${url.protocol}//${host}${url.port ? `:${url.port}` : ""}`;
}
