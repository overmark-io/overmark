import { describe, expect, it } from "vitest";
import { describeUserAgent, displayAddress } from "./ua";

describe("describeUserAgent (dashboard design §5.1)", () => {
  it.each([
    [
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
      "Chrome on macOS",
    ],
    [
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0",
      "Edge on Windows",
    ],
    [
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0",
      "Firefox on Windows",
    ],
    [
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15",
      "Safari on macOS",
    ],
    [
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1",
      "Safari on iOS",
    ],
    [
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.6778.73 Mobile/15E148 Safari/604.1",
      "Chrome on iOS",
    ],
    [
      "Mozilla/5.0 (iPad; CPU OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1",
      "Safari on iPadOS",
    ],
    [
      "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36",
      "Chrome on Android",
    ],
    [
      "Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/26.0 Chrome/122.0.0.0 Mobile Safari/537.36",
      "Samsung Internet on Android",
    ],
    [
      "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 OPR/115.0.0.0",
      "Opera on Linux",
    ],
    [
      "Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
      "Chrome on ChromeOS",
    ],
    ["curl/8.4.0", "Script or command line"],
    ["something odd", "Unknown device"],
    [null, "Unknown device"],
  ])("%s → %s", (ua, expected) => {
    expect(describeUserAgent(ua)).toBe(expected);
  });

  it("hides unspecified addresses", () => {
    expect(displayAddress("0000:0000:0000:0000:0000:0000:0000:0000")).toBeNull();
    expect(displayAddress("::")).toBeNull();
    expect(displayAddress("0.0.0.0")).toBeNull();
    expect(displayAddress("::ffff:203.0.113.7")).toBe("203.0.113.7");
    expect(displayAddress("2001:db8::1")).toBe("2001:db8::1");
    expect(displayAddress("::1")).toBeNull();
  });

  it("shows a stored IPv6 /64 as its network (review L13)", () => {
    expect(displayAddress("2001:0db8:00aa:00bb:0000:0000:0000:0000")).toBe("2001:db8:aa:bb::/64");
    expect(displayAddress("2001:db8:0:0:0:0:0:0")).toBe("2001:db8::/64");
    expect(displayAddress("2001:db8:0:1::")).toBe("2001:db8:0:1::/64");
    expect(displayAddress("2001:db8:aa:bb:1:2:3:4")).toBe("2001:db8:aa:bb:1:2:3:4");
    expect(displayAddress("203.0.113.7")).toBe("203.0.113.7");
    expect(displayAddress(null)).toBeNull();
  });
});
