import { originAllowed } from "@overmark/shared/domains";
import { siteOrigin } from "./snippet";

// The site link for guests (dashboard design §5.4): a page of the customer's site with the
// invite token in the form the widget's loader reads (widget design §2.2). Composed in the open
// dialog only; never stored or logged.

const TOKEN = /^omi_[A-Za-z0-9_-]{20,200}$/;

/** The token of an instance invite link `<base>/invite#omi_…`, or null. */
export function tokenOfInviteLink(link: string): string | null {
  const token = link.split("#")[1] ?? "";
  return TOKEN.test(token) ? token : null;
}

export type SiteLinkResult =
  | { ok: true; link: string }
  | { ok: false; reason: "invalid" | "not-allowed" };

/**
 * `<page URL>#overmark-invite=<token>`; inside an existing hash route (`#/…` or `#!/…`) the
 * parameter joins the route's query instead, so the site's router keeps its place.
 */
export function composeSiteLink(
  page: string,
  token: string,
  allowedDomains: readonly string[],
): SiteLinkResult {
  let url: URL;
  try {
    url = new URL(page.trim());
  } catch {
    return { ok: false, reason: "invalid" };
  }
  if ((url.protocol !== "https:" && url.protocol !== "http:") || url.username || url.password) {
    return { ok: false, reason: "invalid" };
  }
  if (!originAllowed(allowedDomains, url.origin)) return { ok: false, reason: "not-allowed" };
  const param = `overmark-invite=${token}`;
  const hash = url.hash;
  if (hash.startsWith("#/") || hash.startsWith("#!/")) {
    const joined = `${hash}${hash.includes("?") ? "&" : "?"}${param}`;
    return { ok: true, link: `${url.href.slice(0, url.href.length - hash.length)}${joined}` };
  }
  url.hash = param;
  return { ok: true, link: url.href };
}

/** The page the site-link dialog starts with: the first allowed domain's home page. */
export function defaultPage(allowedDomains: readonly string[]): string {
  const first = allowedDomains[0];
  return first ? `${siteOrigin(first)}/` : "";
}
