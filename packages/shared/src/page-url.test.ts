import { describe, expect, it } from "vitest";
import { normalizePageUrl } from "./page-url";

// Comments design §8.3, part A test 2.

const n = (input: string) => normalizePageUrl(input);

describe("normalizePageUrl", () => {
  it("keeps origin, path and a sorted query", () => {
    expect(n("https://shop.test/a/b?z=1&a=2&a=1")).toEqual({
      url: "https://shop.test/a/b?a=1&a=2&z=1",
      origin: "https://shop.test",
      path: "/a/b",
      query: "a=1&a=2&z=1",
    });
  });

  it("trailing slash, tracking parameters and #section are the same page", () => {
    const base = n("https://shop.test/products");
    for (const variant of [
      "https://shop.test/products/",
      "https://shop.test/products//",
      "https://shop.test/products?utm_source=x&utm_medium=y&gclid=1&fbclid=2&msclkid=3&mc_cid=4&mc_eid=5&_ga=6&_gl=7",
      "https://shop.test/products#section",
    ]) {
      const v = n(variant);
      expect(v?.path).toBe(base?.path);
      expect(v?.query).toBe(base?.query);
    }
  });

  it("a different host is the same page; the origin says where", () => {
    const a = n("https://staging.shop.test/x");
    const b = n("https://shop.test/x");
    expect(a?.path).toBe(b?.path);
    expect(a?.origin).toBe("https://staging.shop.test");
  });

  it("a different query keeps the path and differs in query", () => {
    const a = n("https://shop.test/item?id=5");
    const b = n("https://shop.test/item?id=6");
    expect(a?.path).toBe("/item");
    expect(b?.path).toBe("/item");
    expect(a?.query).not.toBe(b?.query);
  });

  it("/a and /A are different pages", () => {
    expect(n("https://shop.test/a")?.path).not.toBe(n("https://shop.test/A")?.path);
  });

  it("the root stays /", () => {
    expect(n("https://shop.test")?.path).toBe("/");
    expect(n("https://shop.test///")?.path).toBe("/");
  });

  it("hash routes become part of the path; their query is dropped", () => {
    expect(n("https://app.test/#/settings/profile/?tab=2")).toEqual({
      url: "https://app.test/#/settings/profile",
      origin: "https://app.test",
      path: "/settings/profile",
      query: "",
    });
    expect(n("https://app.test/base/#!/users/7")?.path).toBe("/base/users/7");
    expect(n("https://app.test/base/#!/users/7")?.url).toBe("https://app.test/base/#!/users/7");
    expect(n("https://app.test/x#/")?.path).toBe("/x");
    expect(n("https://app.test/x#top")?.url).toBe("https://app.test/x");
  });

  it("refuses credentials, non-http schemes, junk and over-long input", () => {
    expect(n("https://user:pw@shop.test/")).toBeNull();
    expect(n("https://user@shop.test/")).toBeNull();
    for (const bad of [
      "javascript:alert(1)",
      "data:text/html,hi",
      "file:///etc/passwd",
      "ftp://shop.test/",
      "mailto:a@b.test",
      "not a url",
      "/relative",
      "",
    ]) {
      expect(n(bad)).toBeNull();
    }
    const long = `https://shop.test/${"a".repeat(2048)}`;
    expect(n(long)).toBeNull();
    expect(n(`https://shop.test/${"a".repeat(2048 - 18)}`)).not.toBeNull();
  });

  it("drops secret-looking parameters", () => {
    const r = n(
      "https://shop.test/cb?token=a&access_token=b&secret=c&password=d&passwd=e&signature=f&sig=g&auth=h&oauth_state=i&session=j&sessionid=k&api_key=l&apikey=m&code=n&keep=1&signal=2&barcode=3",
    );
    expect(r?.query).toBe("barcode=3&keep=1&signal=2");
    expect(r?.url).toBe("https://shop.test/cb?barcode=3&keep=1&signal=2");
  });

  it("is case-insensitive about which parameters are tracking or secret", () => {
    expect(n("https://shop.test/?UTM_Source=x&Token=y&a=1")?.query).toBe("a=1");
  });

  it("drops jwt, otp, key, sid and nonce by exact name, case-insensitive (review L5)", () => {
    const r = n(
      "https://shop.test/intro?token=a&session_id=b&code=c&password=d&id=5&key=S5&jwt=S6&otp=S7&SID=S8&Nonce=S9&csp_nonce=S10&monkey=1&keys=2&sidebar=3&jwt_hint=4",
    );
    expect(r?.query).toBe("id=5&jwt_hint=4&keys=2&monkey=1&sidebar=3");
    expect(r?.url).not.toMatch(/S\d/);
  });

  it("leaves a secret in the path alone (known limitation)", () => {
    expect(n("https://shop.test/reset/abc123")?.path).toBe("/reset/abc123");
  });
});
