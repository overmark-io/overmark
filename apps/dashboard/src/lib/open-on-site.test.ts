import { describe, expect, it } from "vitest";
import { alternateOrigin, openOnSiteUrl } from "./open-on-site";

// Dashboard design §6.3 and §11.2 "Open-on-site link".

describe("open on site", () => {
  it("sets the thread fragment on a plain page, replacing another fragment", () => {
    expect(openOnSiteUrl("https://shop.test/pricing?a=1", "c_1")).toBe(
      "https://shop.test/pricing?a=1#overmark-thread=c_1",
    );
    expect(openOnSiteUrl("https://shop.test/pricing#top", "c_1")).toBe(
      "https://shop.test/pricing#overmark-thread=c_1",
    );
  });

  it("joins a hash route's query instead of replacing the route", () => {
    expect(openOnSiteUrl("https://app.test/#/orders", "c_1")).toBe(
      "https://app.test/#/orders?overmark-thread=c_1",
    );
    expect(openOnSiteUrl("https://app.test/#!/orders/7", "c_1")).toBe(
      "https://app.test/#!/orders/7?overmark-thread=c_1",
    );
  });

  it("drops what normalizePageUrl drops (secrets, tracking)", () => {
    expect(openOnSiteUrl("https://shop.test/a?utm_source=x&token=s&b=2", "c_1")).toBe(
      "https://shop.test/a?b=2#overmark-thread=c_1",
    );
  });

  it.each([
    "javascript:alert(1)",
    "data:text/html,<b>x</b>",
    "https://user:pw@shop.test/",
    "ftp://shop.test/",
    "not a url",
    "",
  ])("no link for %s", (url) => {
    expect(openOnSiteUrl(url, "c_1")).toBeNull();
  });

  it("refuses a strange id and a strange origin", () => {
    expect(openOnSiteUrl("https://shop.test/", "c 1")).toBeNull();
    expect(openOnSiteUrl("https://shop.test/", "c_1", "javascript:x")).toBeNull();
    expect(openOnSiteUrl("https://shop.test/", "c_1", "https://a.test/path")).toBeNull();
  });

  it("re-bases on another origin, keeping path, query and route", () => {
    expect(openOnSiteUrl("https://staging.shop.test/a?b=1", "c_1", "https://shop.test")).toBe(
      "https://shop.test/a?b=1#overmark-thread=c_1",
    );
  });

  it("offers the first allowed domain when it differs from where it was written", () => {
    expect(alternateOrigin(["shop.test"], "https://staging.shop.test")).toBe("https://shop.test");
    expect(alternateOrigin(["shop.test"], "https://shop.test")).toBeNull();
    expect(alternateOrigin(["localhost:3000"], "https://x.test")).toBe("http://localhost:3000");
    expect(alternateOrigin(["*.shop.test"], "https://a.shop.test")).toBeNull();
    expect(alternateOrigin([], "https://a.test")).toBeNull();
  });
});
