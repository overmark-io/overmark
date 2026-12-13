import { describe, expect, it } from "vitest";
import {
  canonicalStatus,
  hasFilters,
  isId,
  listQuery,
  parseCommentsSearch,
  parseInboxSearch,
  parseResetSearch,
  parseSignInSearch,
} from "./search";

describe("search params (dashboard design §2.2)", () => {
  it("sign-in keeps next and known notices only", () => {
    expect(parseSignInSearch({ next: "/inbox", notice: "signed-out", other: "x" })).toEqual({
      next: "/inbox",
      notice: "signed-out",
    });
    expect(parseSignInSearch({ next: 5, notice: "hacked" })).toEqual({});
    expect(parseSignInSearch({ next: "x".repeat(513) })).toEqual({});
  });

  it("reset keeps a token of the token alphabet and an upper-case error", () => {
    expect(parseResetSearch({ token: "abc.DEF_-~1" })).toEqual({ token: "abc.DEF_-~1" });
    expect(parseResetSearch({ token: "<script>", error: "INVALID_TOKEN" })).toEqual({
      error: "INVALID_TOKEN",
    });
    expect(parseResetSearch({ error: "<b>" })).toEqual({});
  });

  it("ids use the server's alphabet", () => {
    expect(isId("abc-DEF_123")).toBe(true);
    expect(isId("a".repeat(65))).toBe(false);
    expect(isId("a/b")).toBe(false);
    expect(isId("")).toBe(false);
  });
});

describe("comments list search (§6.1)", () => {
  it("status: canonical order, defaults omitted, unknown parts reset", () => {
    expect(parseCommentsSearch({ status: "resolved,open" })).toEqual({ status: "open,resolved" });
    expect(parseCommentsSearch({ status: "in_progress,open" })).toEqual({});
    expect(parseCommentsSearch({ status: "open,closed" })).toEqual({});
    expect(parseCommentsSearch({ status: "" })).toEqual({});
    expect(canonicalStatus("resolved,resolved")).toBe("resolved");
  });

  it("page: a path or an http(s) URL, else dropped", () => {
    expect(parseCommentsSearch({ page: "/pricing" })).toEqual({ page: "/pricing" });
    expect(parseCommentsSearch({ page: "https://shop.test/a?b=1" })).toEqual({
      page: "https://shop.test/a?b=1",
    });
    for (const bad of ["javascript:alert(1)", "pricing", "/x\u0001y", "/".repeat(2049)]) {
      expect(parseCommentsSearch({ page: bad })).toEqual({});
    }
  });

  it("assignee, author and q", () => {
    expect(parseCommentsSearch({ assignee: "me", author: "guest:g_1", q: " hi " })).toEqual({
      assignee: "me",
      author: "guest:g_1",
      q: "hi",
    });
    expect(parseCommentsSearch({ assignee: "a/b", author: "admin", q: "x" })).toEqual({});
    expect(parseCommentsSearch({ author: "api_key:k_1" })).toEqual({ author: "api_key:k_1" });
    expect(parseCommentsSearch({ q: "x".repeat(101) })).toEqual({});
    expect(parseCommentsSearch({ other: "1" })).toEqual({});
  });

  it("maps to the API query: a path page becomes url + match=path on any host", () => {
    expect(listQuery({})).toEqual({ status: "open,in_progress" });
    expect(listQuery({ page: "/pricing", status: "resolved", q: "logo" })).toEqual({
      status: "resolved",
      url: "https://page.invalid/pricing",
      match: "path",
      q: "logo",
    });
    expect(listQuery({ page: "https://shop.test/a" }).url).toBe("https://shop.test/a");
    expect(hasFilters({ status: "resolved" })).toBe(false);
    expect(hasFilters({ author: "me" })).toBe(true);
  });
});

describe("inbox search (§7)", () => {
  it("list and unread", () => {
    expect(parseInboxSearch({ list: "mentions", unread: "1" })).toEqual({
      list: "mentions",
      unread: 1,
    });
    expect(parseInboxSearch({ unread: 1 })).toEqual({ unread: 1 });
    expect(parseInboxSearch({ list: "mine" })).toEqual({});
    expect(parseInboxSearch({ list: "all", unread: "yes" })).toEqual({});
  });
});
