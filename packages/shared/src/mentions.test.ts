import { describe, expect, it } from "vitest";
import type { Person } from "./comments";
import { MENTION_TOKEN, parseMentions, splitBody } from "./mentions";

// Comments design part B, test 1: mention tokens in plain-text bodies.

const ann: Person = { type: "user", id: "u_ann", name: "Ann", staff: true };
const gus: Person = { type: "guest", id: "g-gus", name: "Gus", staff: false };

describe("parseMentions", () => {
  it("finds user and guest tokens in order", () => {
    expect(parseMentions("hi @[user:u_ann] and @[guest:g-gus]!")).toEqual([
      { type: "user", id: "u_ann" },
      { type: "guest", id: "g-gus" },
    ]);
  });

  it("returns each person once", () => {
    expect(parseMentions("@[user:a] @[user:a] @[guest:a] @[user:a]")).toEqual([
      { type: "user", id: "a" },
      { type: "guest", id: "a" },
    ]);
  });

  it.each([
    "@[user:]",
    "@[admin:x]",
    "@[user:has space]",
    "@[user:a.b]",
    "@user:a",
    "[user:a]",
    "@[ user:a]",
    "@[user:a",
    `@[user:${"x".repeat(65)}]`,
    "@[USER:a]",
  ])("leaves a malformed token alone: %s", (body) => {
    expect(parseMentions(body)).toEqual([]);
  });

  it("accepts the longest id and is not confused by the global regex state", () => {
    const id = "x".repeat(64);
    expect(parseMentions(`@[user:${id}]`)).toEqual([{ type: "user", id }]);
    expect(parseMentions(`@[user:${id}]`)).toEqual([{ type: "user", id }]);
    expect(MENTION_TOKEN.lastIndex).toBe(0);
  });
});

describe("splitBody", () => {
  it("turns known tokens into mention segments and keeps the text around them", () => {
    expect(splitBody("Hey @[user:u_ann], see @[guest:g-gus].", [ann, gus])).toEqual([
      { text: "Hey " },
      { mention: ann },
      { text: ", see " },
      { mention: gus },
      { text: "." },
    ]);
  });

  it("leaves a token whose person is not in `mentions` as literal text", () => {
    expect(splitBody("ping @[user:u_bob] and @[user:u_ann]", [ann])).toEqual([
      { text: "ping @[user:u_bob] and " },
      { mention: ann },
    ]);
  });

  it("does not match a person by id across types", () => {
    expect(splitBody("@[guest:u_ann]", [ann])).toEqual([{ text: "@[guest:u_ann]" }]);
  });

  it("leaves malformed tokens and markup-looking text as text", () => {
    const body = "<b>@[user:]</b> @[user:u ann]";
    expect(splitBody(body, [ann])).toEqual([{ text: body }]);
  });

  it("handles a body that is only a token, and an empty body", () => {
    expect(splitBody("@[user:u_ann]", [ann])).toEqual([{ mention: ann }]);
    expect(splitBody("", [ann])).toEqual([]);
  });
});
