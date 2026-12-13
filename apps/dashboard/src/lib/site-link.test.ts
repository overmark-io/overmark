import { describe, expect, it } from "vitest";
import { composeSiteLink, defaultPage, tokenOfInviteLink } from "./site-link";

// Dashboard design §5.4 "Site link for guests", widget design §2.2: the fragment form, a
// hash route keeps its place, and a page outside the allowed domains is refused.

const TOKEN = "omi_abcdefghijklmnopqrstuvwxyz012345";
const ALLOWED = ["shop.example.com", "localhost", "http://staging.example.com:8080"];

describe("composeSiteLink", () => {
  it("adds the fragment to a plain page", () => {
    expect(composeSiteLink("https://shop.example.com/pricing", TOKEN, ALLOWED)).toEqual({
      ok: true,
      link: `https://shop.example.com/pricing#overmark-invite=${TOKEN}`,
    });
    expect(composeSiteLink("https://shop.example.com/?a=1", TOKEN, ALLOWED)).toEqual({
      ok: true,
      link: `https://shop.example.com/?a=1#overmark-invite=${TOKEN}`,
    });
  });

  it("replaces a plain fragment", () => {
    const r = composeSiteLink("https://shop.example.com/faq#returns", TOKEN, ALLOWED);
    expect(r).toEqual({ ok: true, link: `https://shop.example.com/faq#overmark-invite=${TOKEN}` });
  });

  it("joins an existing hash route's query", () => {
    expect(composeSiteLink("https://shop.example.com/#/cart", TOKEN, ALLOWED)).toEqual({
      ok: true,
      link: `https://shop.example.com/#/cart?overmark-invite=${TOKEN}`,
    });
    expect(composeSiteLink("https://shop.example.com/#!/cart?step=2", TOKEN, ALLOWED)).toEqual({
      ok: true,
      link: `https://shop.example.com/#!/cart?step=2&overmark-invite=${TOKEN}`,
    });
  });

  it("refuses a page outside the allowed domains, and anything but http(s)", () => {
    expect(composeSiteLink("https://evil.example/", TOKEN, ALLOWED)).toEqual({
      ok: false,
      reason: "not-allowed",
    });
    // https only without a scheme in the entry.
    expect(composeSiteLink("http://shop.example.com/", TOKEN, ALLOWED)).toEqual({
      ok: false,
      reason: "not-allowed",
    });
    expect(composeSiteLink("http://localhost:5173/", TOKEN, ALLOWED).ok).toBe(true);
    expect(composeSiteLink("http://staging.example.com:8080/x", TOKEN, ALLOWED).ok).toBe(true);
    expect(composeSiteLink("javascript:alert(1)", TOKEN, ALLOWED)).toEqual({
      ok: false,
      reason: "invalid",
    });
    expect(composeSiteLink("https://u:p@shop.example.com/", TOKEN, ALLOWED)).toEqual({
      ok: false,
      reason: "invalid",
    });
    expect(composeSiteLink("shop.example.com", TOKEN, ALLOWED)).toEqual({
      ok: false,
      reason: "invalid",
    });
  });

  it("reads the token of an instance link; the default page", () => {
    expect(tokenOfInviteLink(`https://om.example/invite#${TOKEN}`)).toBe(TOKEN);
    expect(tokenOfInviteLink("https://om.example/invite#nope")).toBeNull();
    expect(defaultPage(["shop.example.com"])).toBe("https://shop.example.com/");
    expect(defaultPage(["127.0.0.1:3200"])).toBe("http://127.0.0.1:3200/");
    expect(defaultPage([])).toBe("");
  });
});
