import { afterEach, describe, expect, it } from "vitest";
import { encodeJson } from "./json";

// Widget design §3.3: our encoder equals JSON.stringify, also when a page patched toJSON.

const CORPUS: unknown[] = [
  null,
  true,
  false,
  0,
  -1.5,
  1e21,
  "",
  "plain",
  'quote " and \\ backslash',
  "controls \u0000\u0001\b\f\n\r\t\u001f",
  "separators \u2028\u2029",
  "emoji 😀 and lone \uD800 and \uDC00",
  [],
  [1, "two", null, [3]],
  {},
  { a: 1, b: "x", c: [true, { d: null }] },
  { skipped: undefined, kept: 1 },
  { body: "@[user:abc] hi", anchor: { selector: '[data-testid="x"]', offsetX: 0.25 } },
];

describe("encodeJson", () => {
  it.each(CORPUS.map((v) => [JSON.stringify(v), v]))("%s", (_, value) => {
    expect(encodeJson(value)).toBe(JSON.stringify(value));
  });

  it("refuses what JSON cannot carry", () => {
    expect(() => encodeJson(Number.NaN)).toThrow();
    expect(() => encodeJson(Number.POSITIVE_INFINITY)).toThrow();
    expect(() => encodeJson(new Date())).toThrow();
    expect(() => encodeJson(() => 1)).toThrow();
  });

  describe("with Array.prototype.toJSON and String.prototype.toJSON defined (Prototype.js)", () => {
    const a = Array.prototype as unknown as { toJSON?: unknown };
    const s = String.prototype as unknown as { toJSON?: unknown };
    afterEach(() => {
      delete a.toJSON;
      delete s.toJSON;
    });

    it("still encodes correctly, where JSON.stringify does not", () => {
      a.toJSON = () => "patched array";
      s.toJSON = () => "patched string";
      const value = { list: [1, 2], name: "x" };
      expect(JSON.stringify(value)).not.toBe('{"list":[1,2],"name":"x"}');
      expect(encodeJson(value)).toBe('{"list":[1,2],"name":"x"}');
    });
  });
});
