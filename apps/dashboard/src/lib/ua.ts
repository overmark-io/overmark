// A browser and an operating system from a user agent, for the sessions screen (dashboard
// design §5.1). Rough by design: unknown strings are "Unknown device".

const BROWSERS: [RegExp, string][] = [
  [/\bEdgA?\/|\bEdg\//, "Edge"],
  [/\bOPR\/|\bOpera\b/, "Opera"],
  [/\bSamsungBrowser\//, "Samsung Internet"],
  [/\bFirefox\/|\bFxiOS\//, "Firefox"],
  [/\bCriOS\/|\bHeadlessChrome\/|\bChrome\/|\bChromium\//, "Chrome"],
  [/\bVersion\/[\d.]+.*\bSafari\/|\bMobile\/\w+\s+Safari\b/, "Safari"],
];

const SYSTEMS: [RegExp, string][] = [
  [/\biPad\b/, "iPadOS"],
  [/\biPhone\b|\biPod\b/, "iOS"],
  [/\bAndroid\b/, "Android"],
  [/\bCrOS\b/, "ChromeOS"],
  [/\bWindows\b/, "Windows"],
  [/\bMac OS X\b|\bMacintosh\b/, "macOS"],
  [/\bLinux\b/, "Linux"],
];

export function describeUserAgent(ua: string | null | undefined): string {
  if (!ua) return "Unknown device";
  if (/\bnode\b|\bundici\b|\bcurl\//i.test(ua)) return "Script or command line";
  const browser = BROWSERS.find(([re]) => re.test(ua))?.[1];
  const system = SYSTEMS.find(([re]) => re.test(ua))?.[1];
  if (browser && system) return `${browser} on ${system}`;
  return browser ?? system ?? "Unknown device";
}

/** The eight 16-bit groups of an IPv6 address, or null when `ip` is not one. */
function ipv6Groups(ip: string): number[] | null {
  if (!ip.includes(":") || !/^[0-9a-f:]+$/i.test(ip)) return null;
  const halves = ip.split("::");
  if (halves.length > 2) return null;
  const part = (h: string | undefined) => (h ? h.split(":") : []);
  const head = part(halves[0]);
  const tail = part(halves[1]);
  const missing = 8 - head.length - tail.length;
  if (halves.length === 1 ? missing !== 0 : missing < 1) return null;
  const all = [...head, ...Array<string>(halves.length === 2 ? missing : 0).fill("0"), ...tail];
  if (all.some((g) => g.length < 1 || g.length > 4)) return null;
  return all.map((g) => Number.parseInt(g, 16));
}

/** RFC 5952 text of eight groups: no leading zeros, the longest run of 2+ zero groups as `::`. */
function compressIpv6(groups: number[]): string {
  let best = -1;
  let bestLen = 1;
  for (let i = 0; i < 8; ) {
    if (groups[i] !== 0) {
      i++;
      continue;
    }
    let j = i;
    while (j < 8 && groups[j] === 0) j++;
    if (j - i > bestLen) {
      best = i;
      bestLen = j - i;
    }
    i = j;
  }
  const hex = groups.map((g) => g.toString(16));
  if (best < 0) return hex.join(":");
  return `${hex.slice(0, best).join(":")}::${hex.slice(best + bestLen).join(":")}`;
}

/**
 * An address as text; unspecified and loopback ones (`::`, `::1`, `0.0.0.0`, all-zero groups)
 * as null. Better Auth keeps only the /64 of an IPv6 address, so one whose last 64 bits are zero
 * is shown as that network, `2001:db8:aa:bb::/64` (review L13), not as a zero-padded address.
 */
export function displayAddress(ip: string | null | undefined): string | null {
  if (!ip) return null;
  const bare = ip.replace(/^::ffff:/i, "");
  if (/^[0:]+$/.test(bare) || bare === "0.0.0.0") return null;
  const groups = ipv6Groups(bare);
  if (!groups) return bare;
  if (groups.slice(0, 7).every((g) => g === 0) && groups[7] === 1) return null;
  const text = compressIpv6(groups);
  return groups.slice(4).every((g) => g === 0) ? `${text}/64` : text;
}
