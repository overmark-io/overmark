// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { isSafeNext, safeNext, storeNext, takeStoredNext } from "./next";

// Dashboard design §3.2, §10.4: an open-redirect corpus and valid deep links.

const ORIGIN = "http://localhost:3000";

describe("isSafeNext", () => {
  it.each([
    "//evil.com",
    "//evil.com/path",
    "/\\evil.com",
    "\\\\evil.com",
    "https://evil.com",
    "http://localhost:3000/inbox",
    "javascript:alert(1)",
    "JAVASCRIPT:alert(1)",
    " /inbox",
    "inbox",
    "",
    "/%0d%0aSet-Cookie:x",
    "/inbox\nfoo",
    "/inbox\u0000",
    "/%00",
    "/api/v1/me",
    "/API/v1/me",
    "/api/auth/sign-out",
    "/w.js",
    "/w/app.0123456789abcdef.js",
    "/widget/connect",
    "/invite",
    "/invite#omi_x",
    "/sign-in",
    "/sign-up?next=/x",
    "/sign-in/../inbox/..//evil",
    `/${"a".repeat(600)}`,
    "/%E0%A4%A",
  ])("refuses %j", (value) => {
    expect(isSafeNext(value, ORIGIN)).toBe(false);
    expect(safeNext(value, ORIGIN)).toBe("/");
  });

  it("refuses non-strings", () => {
    for (const v of [null, undefined, 1, {}, ["/inbox"]]) expect(isSafeNext(v, ORIGIN)).toBe(false);
  });

  it.each([
    ["/inbox", "/inbox"],
    ["/p/abc/comments?status=open&q=hi#top", "/p/abc/comments?status=open&q=hi#top"],
    ["/o/xyz/settings/members", "/o/xyz/settings/members"],
    ["/account/sessions", "/account/sessions"],
    ["/inbox/../account", "/account"],
    ["/", "/"],
  ])("accepts %j as %j", (value, expected) => {
    expect(isSafeNext(value, ORIGIN)).toBe(true);
    expect(safeNext(value, ORIGIN)).toBe(expected);
  });
});

describe("stored next", () => {
  afterEach(() => sessionStorage.clear());

  it("is read once, and only when fresh and safe", () => {
    storeNext("/p/abc/comments");
    expect(takeStoredNext()).toBe("/p/abc/comments");
    expect(takeStoredNext()).toBeNull();
    sessionStorage.setItem(
      "overmark:dashboard:next",
      JSON.stringify({ path: "/inbox", at: Date.now() - 31 * 60_000 }),
    );
    expect(takeStoredNext()).toBeNull();
    sessionStorage.setItem(
      "overmark:dashboard:next",
      JSON.stringify({ path: "//evil.com", at: Date.now() }),
    );
    expect(takeStoredNext()).toBeNull();
    sessionStorage.setItem("overmark:dashboard:next", "not json");
    expect(takeStoredNext()).toBeNull();
    storeNext("https://evil.com");
    expect(sessionStorage.getItem("overmark:dashboard:next")).toBeNull();
  });
});
