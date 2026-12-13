// @vitest-environment jsdom
import { consoleLogsSchema } from "@overmark/shared";
import { describe, expect, it } from "vitest";
import { formatLogs, joinArgs, show } from "./console-format";
import type { Entry } from "./types";

// Screenshots design §6.3, §10.1: each formatting rule, cycles, getters never invoked, `%c`,
// collapsing, and the 50-entry and 16 KiB caps checked against the shared schema.

const BASE = "https://feedback.test";
const host = document.createElement("div");
const AT = Date.parse("2026-11-22T10:00:00Z");
const log = (level: "error" | "warn", ...args: unknown[]): Entry => [level, AT, args];
const fmt = (entries: Entry[]) => {
  const out = formatLogs(entries, BASE, host);
  expect(consoleLogsSchema.safeParse(out).success).toBe(true);
  return out;
};

describe("values", () => {
  it("strings, numbers, symbols, bigint, functions", () => {
    expect(show("plain")).toBe("plain");
    expect(show(42)).toBe("42");
    expect(show(Symbol("s"))).toBe("Symbol(s)");
    expect(show(12n)).toBe("12n");
    expect(show(function named() {})).toBe("ƒ named");
    expect(show(() => {})).toBe("ƒ anonymous");
    expect(show(null)).toBe("null");
    expect(show(undefined)).toBe("undefined");
  });

  it("errors with up to three stack lines", () => {
    const e = new TypeError("boom");
    e.stack =
      "TypeError: boom\n    at a (x.js:1:1)\n    at b (x.js:2:2)\n    at c (x.js:3:3)\n    at d (x.js:4:4)";
    expect(show(e)).toBe(
      "TypeError: boom\n  at a (x.js:1:1)\n  at b (x.js:2:2)\n  at c (x.js:3:3)",
    );
  });

  it("elements as tag#id.classes, at most 80", () => {
    const el = document.createElement("button");
    el.id = "buy";
    el.className = "btn primary";
    expect(show(el)).toBe("<button#buy.btn.primary>");
    el.className = "x".repeat(100);
    expect(show(el)).toHaveLength(80);
  });

  it("objects and arrays to depth 2, 10 keys, cycles, getters not run", () => {
    expect(show({ a: 1, b: [1, 2, { c: { d: 1 } }] })).toBe("{a: 1, b: [1, 2, {…}]}");
    expect(show(Array.from({ length: 12 }, (_, i) => i))).toBe("[0, 1, 2, 3, 4, 5, 6, 7, 8, 9, …]");
    const cyc: Record<string, unknown> = { name: "x" };
    cyc.self = cyc;
    expect(show(cyc)).toBe('{name: "x", self: [Circular]}');
    let ran = false;
    const g = {
      get secret() {
        ran = true;
        throw new Error("never");
      },
    };
    expect(show(g)).toBe("{secret: [getter]}");
    expect(ran).toBe(false);
    expect(show({ "a-b": 1 })).toBe('{"a-b": 1}');
  });

  it("look-alikes of errors and elements are read without running their accessors (review R20)", () => {
    const ran: string[] = [];
    const trap = (name: string) => ({
      get() {
        ran.push(name);
        return "x";
      },
      enumerable: false,
    });
    const fake = Object.defineProperties(
      {},
      {
        stack: trap("stack"),
        message: trap("message"),
        name: trap("name"),
        nodeType: trap("nodeType"),
        tagName: trap("tagName"),
      },
    );
    expect(show(fake)).toBe("{}");
    expect(show({ nested: fake })).toBe("{nested: {}}");
    expect(ran).toEqual([]);
    // A foreign frame's error (own data properties) still prints as an error.
    const foreign = {
      name: "TypeError",
      message: "boom",
      stack: "TypeError: boom\n  at f (a.js:1:1)",
    };
    expect(show(foreign)).toBe("TypeError: boom\n  at f (a.js:1:1)");
  });

  it("values of secret-looking keys are never printed (owner, 2026-11-22; review R9)", () => {
    expect(show({ email: "[email]", password: "hunter2-secret" })).toBe(
      '{email: "[email]", password: [redacted]}',
    );
    expect(show({ token: "abc123short", apiKey: "k-991", user: "ada" })).toBe(
      '{token: [redacted], apiKey: [redacted], user: "ada"}',
    );
    expect(show({ auth: { user: "a", pass: "b" }, author: "Ada", session: 4 })).toBe(
      '{auth: [redacted], author: "Ada", session: [redacted]}',
    );
    expect(show({ "x-api-key": "k", cookie: "c=1", headers: { Authorization: "Basic x" } })).toBe(
      '{"x-api-key": [redacted], cookie: [redacted], headers: {Authorization: [redacted]}}',
    );
    // Nothing to hide: an empty value says so.
    expect(show({ password: null })).toBe("{password: null}");
    const out = fmt([log("error", "login", { user: "ada", password: "hunter2-secret" })]);
    expect(out[0]?.message).toBe('login {user: "ada", password: [redacted]}');
    expect(fmt([log("warn", "POST /login password=hunter2-secret&user=ada")])[0]?.message).toBe(
      "POST /login password=[redacted]&user=ada",
    );
  });

  it("a 100 000-character argument is cut before redaction: fast, and within the message cap (review R8)", () => {
    const blob = "Ab9_".repeat(25_000);
    const word = "a".repeat(100_000);
    const t = performance.now();
    const out = fmt([
      log("error", blob),
      log("error", { data: word }),
      log("warn", `${word}@x.test`),
    ]);
    expect(performance.now() - t).toBeLessThan(100);
    expect(out).toHaveLength(3);
    for (const e of out) expect(e.message.length).toBeLessThanOrEqual(500);
    expect(show(word)).toHaveLength(2000);
  });

  it("format strings: %s %d %o substituted, %c and its argument dropped, %% kept", () => {
    expect(joinArgs(["%cStyled %s=%d", "color:red", "n", 4.7])).toBe("Styled n=4");
    expect(joinArgs(["100%% done", "extra"])).toBe("100% done extra");
    expect(joinArgs(["obj %o", { a: 1 }])).toBe("obj {a: 1}");
    expect(joinArgs(["a", 1, { b: 2 }])).toBe("a 1 {b: 2}");
    expect(joinArgs(["missing %s"])).toBe("missing %s");
  });
});

describe("entries", () => {
  it("console calls, uncaught errors, rejections, failed resources", () => {
    const err = new ErrorEvent("error", {
      message: "Uncaught ReferenceError: x is not defined",
      filename: "https://shop.test/app.js",
      lineno: 3,
      colno: 9,
    });
    const rej = new Event("unhandledrejection") as PromiseRejectionEvent;
    Object.defineProperty(rej, "reason", { value: new Error("fetch failed") });
    const img = document.createElement("img");
    img.src = "https://cdn.test/x.png";
    const res = new Event("error");
    Object.defineProperty(res, "target", { value: img });
    const out = fmt([log("warn", "Deprecated"), err, rej, res]);
    expect(out.map((e) => [e.level, e.message.split("\n")[0], e.source])).toEqual([
      ["warn", "Deprecated", undefined],
      ["error", "Uncaught ReferenceError: x is not defined", "https://shop.test/app.js:3:9"],
      ["error", "Unhandled rejection: Error: fetch failed", undefined],
      ["error", "Failed to load img: https://cdn.test/x.png", undefined],
    ]);
    expect(out[0]?.at).toBe("2026-11-22T10:00:00.000Z");
  });

  it("drops the widget's own messages and errors, empty messages and our host's elements", () => {
    const own = new ErrorEvent("error", { message: "x", filename: `${BASE}/w/app.0.js` });
    const ours = document.createElement("img");
    host.append(ours);
    const res = new Event("error");
    Object.defineProperty(res, "target", { value: ours });
    expect(fmt([log("warn", "Overmark: hi"), own, res, log("error", "   ")])).toEqual([]);
  });

  it("redacts messages and sources", () => {
    const out = fmt([log("error", "GET https://api.test/x?token=abc failed for ada@example.com")]);
    expect(out[0]?.message).toBe("GET https://api.test/x?token=[redacted] failed for [email]");
  });

  it("collapses consecutive repeats with (×n)", () => {
    const out = fmt([
      log("error", "same"),
      log("error", "same"),
      log("error", "same"),
      log("warn", "same"),
      log("error", "same"),
    ]);
    expect(out.map((e) => e.message)).toEqual(["same (×3)", "same", "same"]);
  });

  it("keeps the newest 50, cut to 500 characters each and 16 KiB together", () => {
    const many = Array.from({ length: 120 }, (_, i) => log("error", `n${i} ${"x".repeat(600)}`));
    const out = fmt(many);
    expect(out.length).toBeLessThanOrEqual(50);
    expect(out.every((e) => e.message.length <= 500)).toBe(true);
    expect(out.at(-1)?.message.startsWith("n119 ")).toBe(true);
    expect(new TextEncoder().encode(JSON.stringify(out)).length).toBeLessThanOrEqual(16_384);
    const few = fmt(Array.from({ length: 60 }, (_, i) => log("warn", `w${i}`)));
    expect(few).toHaveLength(50);
    expect(few[0]?.message).toBe("w10");
  });

  it("an unreadable argument does not break the rest", () => {
    const hostile = new Proxy(
      {},
      {
        ownKeys() {
          throw new Error("no");
        },
      },
    );
    expect(fmt([log("error", "a", hostile), log("error", "b")]).map((e) => e.message)).toEqual([
      "a [unreadable]",
      "b",
    ]);
  });
});
