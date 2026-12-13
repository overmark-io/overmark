import { describe, expect, it } from "vitest";
import { threadOnSiteUrl } from "./thread-link";

// Notifications design §5.2 "Site link": the dashboard's open-on-site logic, moved here.

describe("threadOnSiteUrl", () => {
  it("sets the thread fragment on a plain page, replacing another fragment", () => {
    expect(threadOnSiteUrl("https://shop.test/pricing?a=1", "c_1")).toBe(
      "https://shop.test/pricing?a=1#overmark-thread=c_1",
    );
    expect(threadOnSiteUrl("https://shop.test/pricing#top", "c_1")).toBe(
      "https://shop.test/pricing#overmark-thread=c_1",
    );
  });

  it("joins a hash route's query instead of replacing the route", () => {
    expect(threadOnSiteUrl("https://app.test/#/orders", "c_1")).toBe(
      "https://app.test/#/orders?overmark-thread=c_1",
    );
    expect(threadOnSiteUrl("https://app.test/#!/orders/7", "c_1")).toBe(
      "https://app.test/#!/orders/7?overmark-thread=c_1",
    );
  });

  it("drops what normalizePageUrl drops (secrets, tracking)", () => {
    expect(threadOnSiteUrl("https://shop.test/a?utm_source=x&token=s&b=2", "c_1")).toBe(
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
    expect(threadOnSiteUrl(url, "c_1")).toBeNull();
  });

  it("refuses a strange id and a strange origin", () => {
    expect(threadOnSiteUrl("https://shop.test/", "c 1")).toBeNull();
    expect(threadOnSiteUrl("https://shop.test/", "c_1", "javascript:x")).toBeNull();
    expect(threadOnSiteUrl("https://shop.test/", "c_1", "https://a.test/path")).toBeNull();
  });

  it("re-bases on another origin, keeping path, query and route", () => {
    expect(threadOnSiteUrl("https://staging.shop.test/a?b=1", "c_1", "https://shop.test")).toBe(
      "https://shop.test/a?b=1#overmark-thread=c_1",
    );
  });
});
