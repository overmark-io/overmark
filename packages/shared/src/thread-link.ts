import { normalizePageUrl } from "./page-url";

// The link that opens a thread on the customer's site (dashboard design §6.3, SA9): the
// comment's page with the `overmark-thread=` fragment the widget's loader reads. Built only from
// `comment.url` after `normalizePageUrl` (http(s), no credentials); never from the title or any
// other field. Shared by the dashboard ("Open on site") and the notification emails ("View on
// site"). Null: no link. Zod-free (export `./thread-link`).

const ID = /^[A-Za-z0-9_-]{1,64}$/;

/** The thread link for `url`, on `origin` instead of its own when given. */
export function threadOnSiteUrl(
  url: string,
  threadId: string,
  origin?: string | null,
): string | null {
  if (!ID.test(threadId)) return null;
  const normalized = normalizePageUrl(url);
  if (!normalized) return null;
  let target: URL;
  try {
    target = new URL(normalized.url);
    if (origin) {
      const o = new URL(origin);
      if ((o.protocol !== "http:" && o.protocol !== "https:") || o.origin !== origin) return null;
      target = new URL(`${target.pathname}${target.search}${target.hash}`, o.origin);
    }
  } catch {
    return null;
  }
  const param = `overmark-thread=${threadId}`;
  const hash = target.hash;
  if (hash.startsWith("#/") || hash.startsWith("#!/")) {
    return `${target.href.slice(0, target.href.length - hash.length)}${hash}${hash.includes("?") ? "&" : "?"}${param}`;
  }
  target.hash = param;
  return target.href;
}
