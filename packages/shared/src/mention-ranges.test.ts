import { describe, expect, it } from "vitest";
import type { Person } from "./comments";
import {
  applyEdit,
  findTrigger,
  fromBody,
  insertMention,
  type MentionModel,
  toBody,
} from "./mention-ranges";

// Widget design §7.4: mention ranges in a plain textarea.

const anna: Person = { type: "user", id: "u_anna", name: "Anna Smith", staff: true };
const gus: Person = { type: "guest", id: "g_gus", name: "Gus", staff: false };

/** "Hi @Anna Smith and @Gus!" */
const base = (): MentionModel => ({
  text: "Hi @Anna Smith and @Gus!",
  mentions: [
    { start: 3, end: 14, person: anna },
    { start: 19, end: 23, person: gus },
  ],
});

describe("applyEdit", () => {
  it("insert before shifts both", () => {
    const m = applyEdit(base(), "Oh, Hi @Anna Smith and @Gus!");
    expect(m.mentions.map((r) => [r.start, r.end])).toEqual([
      [7, 18],
      [23, 27],
    ]);
    expect(toBody(m)).toBe("Oh, Hi @[user:u_anna] and @[guest:g_gus]!");
  });

  it("insert between leaves the first and shifts the second", () => {
    const m = applyEdit(base(), "Hi @Anna Smith, and @Gus!");
    expect(m.mentions.map((r) => r.person.id)).toEqual(["u_anna", "g_gus"]);
    expect(toBody(m)).toBe("Hi @[user:u_anna], and @[guest:g_gus]!");
  });

  it("insert inside a name drops that mention, text stays", () => {
    const m = applyEdit(base(), "Hi @Anna X Smith and @Gus!");
    expect(m.mentions.map((r) => r.person.id)).toEqual(["g_gus"]);
    expect(toBody(m)).toBe("Hi @Anna X Smith and @[guest:g_gus]!");
  });

  it("insert after keeps both", () => {
    const m = applyEdit(base(), "Hi @Anna Smith and @Gus! Thanks.");
    expect(toBody(m)).toBe("Hi @[user:u_anna] and @[guest:g_gus]! Thanks.");
  });

  it("delete across a mention drops it", () => {
    const m = applyEdit(base(), "Hi Smith and @Gus!");
    expect(toBody(m)).toBe("Hi Smith and @[guest:g_gus]!");
  });

  it("paste over both", () => {
    const m = applyEdit(base(), "Hi everyone!");
    expect(m.mentions).toEqual([]);
  });

  it("replace all", () => {
    expect(applyEdit(base(), "x")).toEqual({ text: "x", mentions: [] });
  });

  it("backspace at the end of a name drops it", () => {
    const m = applyEdit(base(), "Hi @Anna Smit and @Gus!");
    expect(m.mentions.map((r) => r.person.id)).toEqual(["g_gus"]);
  });
});

describe("insertMention and findTrigger", () => {
  it("finds @query after whitespace or at the start, not mid-word", () => {
    const m = { text: "Ask @an", mentions: [] };
    expect(findTrigger(m, 7)).toEqual({ start: 4, query: "an" });
    expect(findTrigger({ text: "@", mentions: [] }, 1)).toEqual({ start: 0, query: "" });
    expect(findTrigger({ text: "mail@an", mentions: [] }, 7)).toBeNull();
    expect(findTrigger({ text: "@a\nb", mentions: [] }, 4)).toBeNull();
    expect(findTrigger({ text: `@${"a".repeat(31)}`, mentions: [] }, 32)).toBeNull();
  });

  it("inserts the name with a trailing space and keeps later mentions in place", () => {
    const start = { text: "Ask @an about @Gus", mentions: [{ start: 14, end: 18, person: gus }] };
    const { model, caret } = insertMention(start, 4, 7, anna);
    expect(model.text).toBe("Ask @Anna Smith  about @Gus");
    expect(caret).toBe(16);
    expect(toBody(model)).toBe("Ask @[user:u_anna]  about @[guest:g_gus]");
  });
});

describe("round trip", () => {
  const cases = [
    "plain text",
    "@[user:u_anna] first",
    "Hi @[user:u_anna] and @[guest:g_gus]!",
    "unknown @[user:u_zed] stays",
    "repeat @[user:u_anna] @[user:u_anna]",
    "mixed @[guest:g_gus] @[user:u_zed] @[user:u_anna]",
    "not a token @[user:] or @[robot:x]",
  ];
  it.each(cases)("toBody(fromBody(%j)) is unchanged", (body) => {
    expect(toBody(fromBody(body, [anna, gus]))).toBe(body);
  });

  it("shows known mentions as @name", () => {
    expect(fromBody("Hi @[user:u_anna], @[user:u_zed]", [anna]).text).toBe(
      "Hi @Anna Smith, @[user:u_zed]",
    );
  });
});
