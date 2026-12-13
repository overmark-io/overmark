// Allowed domains of a project (design §7.2): where the widget may run, from which sites a guest
// may join, and on which pages comments may be written.
//
// An entry is a lower-case host with an optional leading `*.` and an optional `:port`, optionally
// preceded by `http://` or `https://` (comments review L8):
// - without a scheme it means https on the default port (443), or on the port it names; the
//   loopback hosts `localhost`, `127.0.0.1` and `[::1]` also match http, and without a port any
//   port, for local development;
// - with a scheme it means exactly that scheme on the port it names, or the scheme's default
//   (`http://staging.example.com:8080`, `http://intranet.example`).

const HOST = String.raw`(?:\*\.)?(?:[a-z0-9-]+\.)*[a-z0-9-]+|\[::1\]`;
export const DOMAIN_PATTERN = new RegExp(String.raw`^(?:https?://)?(?:${HOST})(?::\d{1,5})?$`);
export const MAX_ALLOWED_DOMAINS = 50;

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);
const DEFAULT_PORT = { http: "80", https: "443" } as const;

type Scheme = keyof typeof DEFAULT_PORT;

interface Entry {
  scheme: Scheme | null;
  host: string;
  port: string | null;
}

function parseEntry(entry: string): Entry | null {
  const m = new RegExp(String.raw`^(?:(https?)://)?(${HOST})(?::(\d{1,5}))?$`).exec(entry);
  if (!m) return null;
  return { scheme: (m[1] as Scheme | undefined) ?? null, host: m[2] ?? "", port: m[3] ?? null };
}

export function isValidDomainPattern(entry: string): boolean {
  if (!DOMAIN_PATTERN.test(entry)) return false;
  const parsed = parseEntry(entry);
  if (!parsed) return false;
  return parsed.port === null || (Number(parsed.port) >= 1 && Number(parsed.port) <= 65535);
}

function hostMatches(pattern: string, host: string): boolean {
  if (pattern.startsWith("*.")) {
    const apex = pattern.slice(2);
    return host.endsWith(`.${apex}`) && host.length > apex.length + 1;
  }
  return host === pattern;
}

/**
 * Whether `origin` (e.g. `https://shop.example.com:8443`) matches one of the entries, as the
 * header above describes. `example.com` matches only that host; `*.example.com` any subdomain
 * but not the apex. An empty list allows nothing.
 */
export function originAllowed(allowedDomains: readonly string[], origin: string): boolean {
  // An Origin header is exactly `scheme://host[:port]`; anything else does not match.
  const m = /^(https?):\/\/([a-z0-9.-]+|\[::1\])(?::(\d{1,5}))?$/i.exec(origin.trim());
  if (!m) return false;
  const scheme = (m[1] ?? "").toLowerCase() as Scheme;
  const host = (m[2] ?? "").toLowerCase();
  const port = m[3] ?? DEFAULT_PORT[scheme];
  return allowedDomains.some((raw) => {
    const entry = parseEntry(raw);
    if (!entry || !hostMatches(entry.host, host)) return false;
    if (entry.scheme !== null) {
      return scheme === entry.scheme && port === (entry.port ?? DEFAULT_PORT[entry.scheme]);
    }
    if (LOOPBACK.has(entry.host)) return entry.port === null || port === entry.port;
    return scheme === "https" && port === (entry.port ?? DEFAULT_PORT.https);
  });
}
