import { lookup as dnsLookup } from "node:dns";
import { BlockList, isIP } from "node:net";

// Where webhooks may be sent (MCP and webhooks design §3.5). The address check runs in the
// socket's `lookup` hook (`safeLookup`), so the address that is checked is the one that is
// connected to: no second resolution, no DNS-rebinding gap. IP-literal hosts never reach
// `lookup`; `checkAddress` is called for them before the request. Self-hosters reach private
// services only through `WEBHOOK_ALLOWED_HOSTS` (instance environment, never the UI).

export interface WebhookPolicy {
  /** `NODE_ENV=production`: https only, unless the host is allowlisted. */
  production: boolean;
  /** `WEBHOOK_ALLOWED_HOSTS`: lower-case host names (exact) and CIDRs. */
  allowedHosts: { names: readonly string[]; cidrs: readonly string[] };
}

export interface ResolvedAddress {
  address: string;
  family: 4 | 6;
}

/** Every address of a host name (`dns.lookup` with `all`); tests pass a stub. */
export type Resolver = (hostname: string) => Promise<ResolvedAddress[]>;

export const systemResolver: Resolver = (hostname) =>
  new Promise((resolve, reject) => {
    dnsLookup(hostname, { all: true, verbatim: true }, (error, addresses) => {
      if (error) reject(error);
      else resolve(addresses.map((a) => ({ address: a.address, family: a.family === 6 ? 6 : 4 })));
    });
  });

/** Why a URL or an address was refused; `message` is what `last_error` and the 400 say. */
export class WebhookUrlError extends Error {
  override name = "WebhookUrlError";
  constructor(
    readonly reason: "shape" | "scheme" | "local_name" | "private" | "unresolvable",
    message: string,
  ) {
    super(message);
  }
}

/** The error `safeLookup` hands to the socket; `code` is what Node reports. */
export class AddressRefusedError extends Error {
  override name = "AddressRefusedError";
  readonly code = "EADDRREFUSED";
  constructor() {
    super("address refused (private network)");
  }
}

const BLOCKED_V4 = [
  "0.0.0.0/8",
  "10.0.0.0/8",
  "100.64.0.0/10",
  "127.0.0.0/8",
  "169.254.0.0/16",
  "172.16.0.0/12",
  "192.0.0.0/24",
  "192.0.2.0/24",
  "192.88.99.0/24",
  "192.168.0.0/16",
  "198.18.0.0/15",
  "198.51.100.0/24",
  "203.0.113.0/24",
  "224.0.0.0/4",
  "240.0.0.0/4",
];

// The design's list, plus the deprecated IPv4-compatible range (`::a.b.c.d`), Teredo and the
// local-use NAT64 prefix (deviation A2-4): none is a public destination.
const BLOCKED_V6 = [
  "::/96",
  "100::/64",
  "2001::/32",
  "2001:db8::/32",
  "64:ff9b:1::/48",
  "fc00::/7",
  "fe80::/10",
  "fec0::/10",
  "ff00::/8",
];

const blocked = new BlockList();
for (const cidr of BLOCKED_V4) addCidr(blocked, cidr);
for (const cidr of BLOCKED_V6) addCidr(blocked, cidr);

function addCidr(list: BlockList, cidr: string): void {
  const [net, bits] = cidr.split("/") as [string, string];
  const family = isIP(net);
  if (family === 0) throw new Error(`not a CIDR: ${cidr}`);
  list.addSubnet(net, Number(bits), family === 6 ? "ipv6" : "ipv4");
}

/** Whether `value` is a valid CIDR (`10.0.5.0/24`, `fd00::/8`). */
export function isCidr(value: string): boolean {
  const m = /^([^/]+)\/(\d{1,3})$/.exec(value);
  if (!m) return false;
  const family = isIP(m[1] as string);
  const bits = Number(m[2]);
  if (family === 0 || bits > (family === 6 ? 128 : 32)) return false;
  return true;
}

/** The 8 groups of an IPv6 address (with an embedded dotted IPv4 tail expanded). */
function v6Groups(address: string): number[] | null {
  let a = address.toLowerCase();
  const zone = a.indexOf("%");
  if (zone >= 0) a = a.slice(0, zone);
  const tail = /(\d+\.\d+\.\d+\.\d+)$/.exec(a);
  if (tail) {
    const o = (tail[1] as string).split(".").map(Number);
    if (o.some((n) => n > 255)) return null;
    const [b0, b1, b2, b3] = o as [number, number, number, number];
    a = `${a.slice(0, -(tail[1] as string).length)}${((b0 << 8) | b1).toString(16)}:${((b2 << 8) | b3).toString(16)}`;
  }
  const halves = a.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? (halves[0] as string).split(":") : [];
  const rest = halves.length === 2 && halves[1] ? (halves[1] as string).split(":") : [];
  const fill = halves.length === 2 ? 8 - head.length - rest.length : 0;
  const parts = [...head, ...Array(Math.max(fill, 0)).fill("0"), ...rest];
  if (parts.length !== 8) return null;
  const groups = parts.map((p) => Number.parseInt(p, 16));
  return groups.some((g) => Number.isNaN(g) || g < 0 || g > 0xffff) ? null : groups;
}

const v4Of = (hi: number, lo: number) => `${hi >> 8}.${hi & 0xff}.${lo >> 8}.${lo & 0xff}`;

/**
 * The IPv4 address an IPv6 address carries, for IPv4-mapped (`::ffff:0:0/96`), NAT64
 * (`64:ff9b::/96`) and 6to4 (`2002::/16`) forms; null otherwise.
 */
export function embeddedV4(address: string): string | null {
  const g = v6Groups(address);
  if (!g) return null;
  const [g0, g1, g2, g3, g4, g5, g6, g7] = g as [
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0xffff) {
    return v4Of(g6, g7);
  }
  if (g0 === 0x64 && g1 === 0xff9b && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) {
    return v4Of(g6, g7);
  }
  if (g0 === 0x2002) return v4Of(g1, g2);
  return null;
}

/** The address with brackets and IPv4-mapped/NAT64/6to4 wrapping removed. */
export function normalizeAddress(address: string): { address: string; family: 4 | 6 } | null {
  const a = address.replace(/^\[|\]$/g, "");
  const family = isIP(a);
  if (family === 4) return { address: a, family: 4 };
  if (family !== 6) return null;
  const inner = embeddedV4(a);
  return inner ? { address: inner, family: 4 } : { address: a, family: 6 };
}

/** Whether the address is in a blocked range (also through an embedded IPv4 address). */
export function isBlockedAddress(address: string): boolean {
  const raw = address.replace(/^\[|\]$/g, "");
  const family = isIP(raw);
  if (family === 0) return true;
  if (blocked.check(raw, family === 6 ? "ipv6" : "ipv4")) return true;
  const n = normalizeAddress(raw);
  if (!n) return true;
  if (n.address !== raw && blocked.check(n.address, "ipv4")) return true;
  return false;
}

/** The compiled `WEBHOOK_ALLOWED_HOSTS`. */
export interface Allowlist {
  name(hostname: string): boolean;
  address(address: string): boolean;
}

export function compileAllowlist(policy: WebhookPolicy): Allowlist {
  const names = new Set(policy.allowedHosts.names.map((n) => n.toLowerCase().replace(/\.$/, "")));
  const list = new BlockList();
  let any = false;
  for (const cidr of policy.allowedHosts.cidrs) {
    addCidr(list, cidr);
    any = true;
  }
  return {
    name: (hostname) => names.has(bareHost(hostname)),
    address(address) {
      if (!any) return false;
      const n = normalizeAddress(address);
      if (!n) return false;
      const raw = address.replace(/^\[|\]$/g, "");
      return (
        list.check(n.address, n.family === 6 ? "ipv6" : "ipv4") ||
        (raw !== n.address && list.check(raw, "ipv6"))
      );
    },
  };
}

/** Lower case, without IPv6 brackets or a trailing dot. */
export function bareHost(hostname: string): string {
  return hostname
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/\.$/, "");
}

export interface CheckedUrl {
  url: URL;
  /** The host without brackets or trailing dot. */
  host: string;
  /** An IP literal host (checked here; `lookup` never runs for it). */
  literal: boolean;
  /** The host name is in `WEBHOOK_ALLOWED_HOSTS`: no address rule applies. */
  allowedByName: boolean;
  /**
   * http in production for a host that is not allowlisted by name: only addresses inside an
   * allowlisted CIDR may be connected to.
   */
  requireAllowedAddress: boolean;
}

/**
 * The URL rules (§3.5): WHATWG parse, https (or http outside production or for an allowlisted
 * host), no credentials, no fragment, ≤ 2048 characters, no `localhost` names unless
 * allowlisted, and an IP-literal host must pass the address check. Throws `WebhookUrlError`.
 */
export function checkUrl(raw: string, policy: WebhookPolicy, allow = compileAllowlist(policy)) {
  if (raw.length > 2048) throw new WebhookUrlError("shape", "The URL is too long.");
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new WebhookUrlError("shape", "Enter a full URL like https://example.com/hooks.");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new WebhookUrlError("scheme", "The URL must start with https://.");
  }
  if (url.username || url.password) {
    throw new WebhookUrlError("shape", "The URL must not contain a user name or password.");
  }
  if (raw.includes("#")) {
    throw new WebhookUrlError("shape", "The URL must not contain a #fragment.");
  }
  if (!url.hostname) throw new WebhookUrlError("shape", "The URL needs a host.");
  const host = bareHost(url.hostname);
  const literal = isIP(host) !== 0;
  const allowedByName = allow.name(host);
  const allowedLiteral = literal && allow.address(host);
  const httpNeedsAllowlist =
    url.protocol === "http:" && policy.production && !allowedByName && !allowedLiteral;
  // In production a host name over http passes only if it resolves into an allowlisted CIDR
  // (checked at connect, `requireAllowedAddress`); with no CIDR to land in, refuse now.
  if (httpNeedsAllowlist && (literal || policy.allowedHosts.cidrs.length === 0)) {
    throw new WebhookUrlError("scheme", "The URL must start with https://.");
  }
  if (!allowedByName && (host === "localhost" || host.endsWith(".localhost"))) {
    throw new WebhookUrlError("local_name", "That address is on a private network.");
  }
  if (literal && !allowedLiteral && isBlockedAddress(host)) {
    throw new WebhookUrlError("private", "That address is on a private network.");
  }
  return {
    url,
    host,
    literal,
    allowedByName,
    requireAllowedAddress: httpNeedsAllowlist,
  } satisfies CheckedUrl;
}

/** Whether one resolved address may be connected to for `checked`. */
export function addressAllowed(checked: CheckedUrl, address: string, allow: Allowlist): boolean {
  if (checked.allowedByName) return true;
  if (allow.address(address)) return true;
  if (checked.requireAllowedAddress) return false;
  return !isBlockedAddress(address);
}

type LookupCallback = (
  error: NodeJS.ErrnoException | null,
  address: string | { address: string; family: number }[],
  family?: number,
) => void;

/**
 * The `lookup` for our Agents: resolves every address of the host, refuses the connection if
 * any one is not allowed (`EADDRREFUSED`), and hands the checked addresses to the socket.
 */
export function safeLookup(
  checkedFor: (hostname: string) => CheckedUrl | null,
  allow: Allowlist,
  resolve: Resolver,
) {
  return (
    hostname: string,
    options: { all?: boolean; family?: number | string } | number,
    callback: LookupCallback,
  ): void => {
    const all = typeof options === "object" && options.all === true;
    const checked = checkedFor(hostname);
    resolve(hostname).then(
      (addresses) => {
        if (
          !checked ||
          addresses.length === 0 ||
          addresses.some((a) => !addressAllowed(checked, a.address, allow))
        ) {
          callback(new AddressRefusedError(), all ? [] : "", undefined);
          return;
        }
        if (all) callback(null, addresses);
        else callback(null, (addresses[0] as ResolvedAddress).address, addresses[0]?.family);
      },
      (error: NodeJS.ErrnoException) => callback(error, all ? [] : "", undefined),
    );
  };
}
