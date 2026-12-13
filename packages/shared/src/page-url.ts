// Page URLs of comments (comments design §8.3): the cleaned form that is stored, and the keys a
// page is looked up by. The host is ignored when matching (staging and production share
// comments); the query is compared separately and reported as `exactPage`.

export const MAX_PAGE_URL_LENGTH = 2048;

export interface NormalizedPageUrl {
  /** Cleaned URL: origin, path as given, normalised query, client-side route fragment. */
  url: string;
  origin: string;
  /** Lookup key: path without trailing slashes (root stays `/`), plus a hash route. */
  path: string;
  /** Tracking and secret-looking parameters removed, sorted by name then value. */
  query: string;
}

const TRACKING = /^(utm_.*|gclid|fbclid|msclkid|mc_cid|mc_eid|_ga|_gl)$/i;
/**
 * Names that look like secrets: substrings, plus a few exact names (review L5). Secrets in the
 * path (`/reset/<token>`) are not detected; see the design's known limitations.
 */
const SECRET =
  /(token|secret|passw|signature|auth|session|api_?key|nonce)|^(sig|code|jwt|otp|key|sid)$/i;

function stripTrailingSlashes(path: string): string {
  const stripped = path.replace(/\/+$/, "");
  return stripped === "" ? "/" : stripped;
}

/** The part of a `#/…` or `#!/…` fragment that names a client-side route, else null. */
function routeFragment(hash: string): { marker: string; route: string } | null {
  const m = /^#(!?)(\/[^?]*)/.exec(hash);
  if (!m) return null;
  return { marker: `#${m[1] ?? ""}`, route: m[2] ?? "/" };
}

export function normalizePageUrl(input: string): NormalizedPageUrl | null {
  if (typeof input !== "string" || input.length > MAX_PAGE_URL_LENGTH) return null;
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (url.username !== "" || url.password !== "") return null;

  const origin = url.origin;
  const params = [...url.searchParams.entries()].filter(
    ([name]) => !TRACKING.test(name) && !SECRET.test(name),
  );
  params.sort(([an, av], [bn, bv]) =>
    an < bn ? -1 : an > bn ? 1 : av < bv ? -1 : av > bv ? 1 : 0,
  );
  const query = new URLSearchParams(params).toString();

  let path = stripTrailingSlashes(url.pathname);
  let fragment = "";
  const route = routeFragment(url.hash);
  if (route) {
    const cleanRoute = stripTrailingSlashes(route.route);
    if (cleanRoute !== "/") path = path === "/" ? cleanRoute : `${path}${cleanRoute}`;
    fragment = `${route.marker}${cleanRoute}`;
  }

  const cleaned = `${origin}${url.pathname}${query ? `?${query}` : ""}${fragment}`;
  if (cleaned.length > MAX_PAGE_URL_LENGTH || path.length > MAX_PAGE_URL_LENGTH) return null;
  return { url: cleaned, origin, path, query };
}
