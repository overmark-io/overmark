import { describe, expect, it } from "vitest";
import {
  addressAllowed,
  checkUrl,
  compileAllowlist,
  embeddedV4,
  isBlockedAddress,
  isCidr,
  safeLookup,
  type WebhookPolicy,
  WebhookUrlError,
} from "./ssrf";

// MCP and webhooks design §3.5, §6.1.

const prod: WebhookPolicy = { production: true, allowedHosts: { names: [], cidrs: [] } };
const dev: WebhookPolicy = { production: false, allowedHosts: { names: [], cidrs: [] } };

const reason = (raw: string, policy = prod): string | null => {
  try {
    checkUrl(raw, policy);
    return null;
  } catch (error) {
    if (error instanceof WebhookUrlError) return error.reason;
    throw error;
  }
};

describe("blocked address ranges", () => {
  const ranges: [string, string, string][] = [
    ["0.0.0.0/8", "0.0.0.0", "0.255.255.255"],
    ["10.0.0.0/8", "10.0.0.0", "10.255.255.255"],
    ["100.64.0.0/10", "100.64.0.0", "100.127.255.255"],
    ["127.0.0.0/8", "127.0.0.0", "127.255.255.255"],
    ["169.254.0.0/16", "169.254.0.0", "169.254.255.255"],
    ["172.16.0.0/12", "172.16.0.0", "172.31.255.255"],
    ["192.0.0.0/24", "192.0.0.0", "192.0.0.255"],
    ["192.0.2.0/24", "192.0.2.0", "192.0.2.255"],
    ["192.88.99.0/24", "192.88.99.0", "192.88.99.255"],
    ["192.168.0.0/16", "192.168.0.0", "192.168.255.255"],
    ["198.18.0.0/15", "198.18.0.0", "198.19.255.255"],
    ["198.51.100.0/24", "198.51.100.0", "198.51.100.255"],
    ["203.0.113.0/24", "203.0.113.0", "203.0.113.255"],
    ["224.0.0.0/4", "224.0.0.0", "239.255.255.255"],
    ["240.0.0.0/4", "240.0.0.0", "255.255.255.255"],
    ["::/128", "::", "::"],
    ["::1/128", "::1", "::1"],
    ["100::/64", "100::", "100::ffff:ffff:ffff:ffff"],
    ["2001:db8::/32", "2001:db8::", "2001:db8:ffff:ffff:ffff:ffff:ffff:ffff"],
    ["fc00::/7", "fc00::", "fdff:ffff:ffff:ffff:ffff:ffff:ffff:ffff"],
    ["fe80::/10", "fe80::", "febf:ffff:ffff:ffff:ffff:ffff:ffff:ffff"],
    ["fec0::/10", "fec0::", "feff:ffff:ffff:ffff:ffff:ffff:ffff:ffff"],
    ["ff00::/8", "ff00::", "ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff"],
  ];
  it.each(ranges)("%s: first and last blocked", (_range, first, last) => {
    expect(isBlockedAddress(first)).toBe(true);
    expect(isBlockedAddress(last)).toBe(true);
  });

  it("an address inside each IPv4 range is blocked, and its neighbours outside are not", () => {
    for (const a of ["10.1.2.3", "172.20.0.1", "192.168.1.1", "169.254.169.254", "100.100.0.1"]) {
      expect(isBlockedAddress(a), a).toBe(true);
    }
    for (const a of [
      "9.255.255.255",
      "11.0.0.0",
      "172.15.255.255",
      "172.32.0.0",
      "100.63.255.255",
      "100.128.0.0",
    ]) {
      expect(isBlockedAddress(a), a).toBe(false);
    }
  });

  it("unwraps IPv4-mapped, NAT64 and 6to4 forms", () => {
    expect(embeddedV4("::ffff:127.0.0.1")).toBe("127.0.0.1");
    expect(embeddedV4("::ffff:7f00:1")).toBe("127.0.0.1");
    expect(embeddedV4("64:ff9b::a00:1")).toBe("10.0.0.1");
    expect(embeddedV4("2002:c0a8:0101::1")).toBe("192.168.1.1");
    expect(embeddedV4("2606:4700::1111")).toBeNull();
    for (const a of [
      "::ffff:127.0.0.1",
      "::ffff:a9fe:a9fe",
      "64:ff9b::10.0.0.1",
      "2002:0a00:0001::",
      "::127.0.0.1",
    ]) {
      expect(isBlockedAddress(a), a).toBe(true);
    }
    // Wrapped public addresses pass.
    expect(isBlockedAddress("::ffff:8.8.8.8")).toBe(false);
    expect(isBlockedAddress("64:ff9b::808:808")).toBe(false);
    expect(isBlockedAddress("2002:0808:0808::1")).toBe(false);
  });

  it("public v4 and v6 addresses pass", () => {
    for (const a of [
      "8.8.8.8",
      "1.1.1.1",
      "93.184.216.34",
      "2606:4700:4700::1111",
      "2a00:1450:4001::200e",
    ]) {
      expect(isBlockedAddress(a), a).toBe(false);
    }
  });

  it("reads CIDRs", () => {
    expect(isCidr("10.0.5.0/24")).toBe(true);
    expect(isCidr("fd00::/8")).toBe(true);
    expect(isCidr("10.0.5.0/33")).toBe(false);
    expect(isCidr("n8n/24")).toBe(false);
  });
});

describe("URL rules", () => {
  it("refuse IP literals in private ranges, in every spelling the URL parser normalises", () => {
    for (const raw of [
      "https://127.0.0.1/",
      "https://[::1]/",
      "https://[::ffff:127.0.0.1]/",
      "https://2130706433/",
      "https://0x7f.1/",
      "https://127.1/",
      "https://0177.0.0.1/",
      "https://169.254.169.254/latest/meta-data",
      "https://[fd00::1]/",
    ]) {
      expect(reason(raw), raw).toBe("private");
    }
  });

  it("refuse localhost names unless allowlisted", () => {
    expect(reason("https://localhost/")).toBe("local_name");
    expect(reason("https://localhost./")).toBe("local_name");
    expect(reason("https://a.localhost/")).toBe("local_name");
    expect(reason("https://A.LOCALHOST./")).toBe("local_name");
    const allow = { production: true, allowedHosts: { names: ["localhost"], cidrs: [] } };
    expect(reason("http://localhost:5678/", allow)).toBeNull();
  });

  it("refuse userinfo, fragments, other schemes, junk and over-long URLs", () => {
    expect(reason("https://user:pw@example.com/")).toBe("shape");
    expect(reason("https://user@example.com/")).toBe("shape");
    expect(reason("https://example.com/#x")).toBe("shape");
    expect(reason("https://example.com/#")).toBe("shape");
    expect(reason("ftp://example.com/")).toBe("scheme");
    expect(reason("javascript:alert(1)")).toBe("scheme");
    expect(reason("not a url")).toBe("shape");
    expect(reason(`https://example.com/${"a".repeat(2048)}`)).toBe("shape");
  });

  it("http is refused in production and allowed in development", () => {
    expect(reason("http://example.com/hook")).toBe("scheme");
    expect(reason("http://example.com/hook", dev)).toBeNull();
    expect(reason("https://example.com/hook")).toBeNull();
    // Private stays private in development too.
    expect(reason("http://10.0.0.1/", dev)).toBe("private");
  });

  it("accept IDN hosts (as punycode)", () => {
    const { url, host } = checkUrl("https://bücher.example/hook", prod);
    expect(host).toBe("xn--bcher-kva.example");
    expect(url.href).toBe("https://xn--bcher-kva.example/hook");
  });

  it("an allowlisted host name or CIDR skips the private and https rules", () => {
    const policy: WebhookPolicy = {
      production: true,
      allowedHosts: { names: ["n8n"], cidrs: ["10.0.5.0/24", "127.0.0.1/32"] },
    };
    expect(reason("http://n8n:5678/webhook", policy)).toBeNull();
    expect(reason("http://N8N./webhook", policy)).toBeNull();
    expect(reason("http://10.0.5.7/", policy)).toBeNull();
    expect(reason("http://127.0.0.1:3202/hook", policy)).toBeNull();
    expect(reason("http://10.0.6.7/", policy)).toBe("scheme");
    expect(reason("https://10.0.6.7/", policy)).toBe("private");
    // An http host name in production may only land inside an allowed CIDR.
    const allow = compileAllowlist(policy);
    const checked = checkUrl("http://svc.internal.example/", policy, allow);
    expect(checked.requireAllowedAddress).toBe(true);
    expect(addressAllowed(checked, "10.0.5.9", allow)).toBe(true);
    expect(addressAllowed(checked, "8.8.8.8", allow)).toBe(false);
    const https = checkUrl("https://hooks.example.com/", policy, allow);
    expect(addressAllowed(https, "8.8.8.8", allow)).toBe(true);
    expect(addressAllowed(https, "10.0.6.1", allow)).toBe(false);
    expect(addressAllowed(https, "10.0.5.1", allow)).toBe(true);
    expect(addressAllowed(https, "::ffff:10.0.5.1", allow)).toBe(true);
  });
});

describe("safeLookup", () => {
  const run = (addresses: string[], all: boolean) =>
    new Promise<{ error: NodeJS.ErrnoException | null; result: unknown }>((resolve) => {
      const checked = checkUrl("https://hooks.example.com/", prod);
      const lookup = safeLookup(
        () => checked,
        compileAllowlist(prod),
        async () =>
          addresses.map((address) => ({ address, family: address.includes(":") ? 6 : 4 })),
      );
      lookup("hooks.example.com", { all }, (error, result) => resolve({ error, result }));
    });

  it("hands public addresses to the socket", async () => {
    expect(await run(["93.184.216.34"], false)).toEqual({ error: null, result: "93.184.216.34" });
    const both = await run(["93.184.216.34", "2606:2800:220:1::1"], true);
    expect(both.error).toBeNull();
    expect(both.result).toHaveLength(2);
  });

  it("refuses the connection when any one address is private (EADDRREFUSED)", async () => {
    const out = await run(["93.184.216.34", "10.0.0.1"], true);
    expect(out.error?.code).toBe("EADDRREFUSED");
    expect((await run(["::ffff:192.168.0.1"], false)).error?.code).toBe("EADDRREFUSED");
    expect((await run([], false)).error?.code).toBe("EADDRREFUSED");
  });
});
