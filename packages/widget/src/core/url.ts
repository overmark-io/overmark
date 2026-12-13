import { MAX_PAGE_URL_LENGTH, normalizePageUrl } from "@overmark/shared/page-url";

// Page identity and URL changes (widget design §2.4, §5.2, §8.3).

/** The URL sent to the server: `location.href`, or origin + path when it is too long. */
export function pageUrl(loc: Pick<Location, "href" | "origin" | "pathname">): string {
  return loc.href.length > MAX_PAGE_URL_LENGTH ? loc.origin + loc.pathname : loc.href;
}

/** What makes two URLs the same page: path and query after normalising. Null for non-http. */
export function pageKey(href: string): string | null {
  const n = normalizePageUrl(href);
  return n ? `${n.path}?${n.query}` : null;
}

/**
 * Where a jump to a comment goes: its URL normalised, with the origin replaced by the one the
 * person is on (open question 5). Null when the URL is not an http(s) page.
 */
export function jumpTarget(url: string, currentOrigin: string): string | null {
  const n = normalizePageUrl(url);
  if (!n) return null;
  return currentOrigin + n.url.slice(n.origin.length);
}

/** The query string of a page URL (`?id=5`), shown for other versions of a page. */
export function versionOf(url: string): string {
  const n = normalizePageUrl(url);
  return n?.query ? `?${n.query}` : "";
}

interface NavigationLike {
  addEventListener(type: "currententrychange", fn: () => void): void;
  removeEventListener(type: "currententrychange", fn: () => void): void;
}

/**
 * Calls `onChange(key, href)` when the page (path or query) changes, debounced 150 ms. Uses the
 * Navigation API when present, plus `popstate` and `hashchange`; without it a 500 ms comparison
 * of `location.href`. `history.pushState` is never patched. Returns a stop function.
 */
export function watchPage(
  win: Window & { navigation?: NavigationLike },
  onChange: (key: string | null, href: string) => void,
  timers: Pick<Window, "setTimeout" | "clearTimeout" | "setInterval" | "clearInterval"> = win,
): () => void {
  let lastHref = win.location.href;
  let lastKey = pageKey(lastHref);
  let debounce: number | undefined;
  const check = () => {
    const href = win.location.href;
    if (href === lastHref) return;
    lastHref = href;
    timers.clearTimeout(debounce);
    debounce = timers.setTimeout(() => {
      const key = pageKey(win.location.href);
      if (key !== lastKey) {
        lastKey = key;
        onChange(key, win.location.href);
      }
    }, 150);
  };
  const nav = win.navigation;
  nav?.addEventListener("currententrychange", check);
  win.addEventListener("popstate", check);
  win.addEventListener("hashchange", check);
  const poll = nav ? undefined : timers.setInterval(check, 500);
  return () => {
    nav?.removeEventListener("currententrychange", check);
    win.removeEventListener("popstate", check);
    win.removeEventListener("hashchange", check);
    timers.clearInterval(poll);
    timers.clearTimeout(debounce);
  };
}
