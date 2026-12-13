import { describe, expect, it } from "vitest";
import {
  COMMENT_LIMITS,
  type Comment,
  createCommentBody,
  highlightSchema,
  listCommentsQuery,
  peopleQuery,
  replyBody,
  SCREENSHOT_LIMITS,
  screenshotInput,
  updateCommentBody,
} from "./comments";

// Every size limit and every text field of the comment request schemas (comments design §2.1,
// §2.6, §8.1).

const anchor = {
  selector: "#buy",
  xpath: "/html/body/button",
  textSnippet: "Buy now",
  offsetX: 0.5,
  offsetY: 0.25,
};
const viewport = { w: 1280, h: 800, dpr: 2, scrollX: 0, scrollY: 120 };
const valid = {
  body: "Looks off",
  url: "https://shop.test/a",
  pageTitle: "Shop",
  anchor,
  viewport,
  userAgent: "Mozilla/5.0",
  consoleLogs: [
    { level: "error", message: "boom", source: "app.js:1", at: "2026-11-16T10:00:00Z" },
  ],
  metadata: { plan: "pro", seats: 3, beta: true, none: null },
};

const ok = (body: unknown) => createCommentBody.safeParse(body).success;

/** Sets a dotted path inside a deep copy of `valid`. */
function withField(path: string, value: unknown): Record<string, unknown> {
  const copy = structuredClone(valid) as Record<string, unknown>;
  const keys = path.split(".");
  let at = copy as Record<string, unknown>;
  for (const key of keys.slice(0, -1)) at = at[key] as Record<string, unknown>;
  at[keys[keys.length - 1] as string] = value;
  return copy;
}

describe("createCommentBody", () => {
  it("accepts the full valid body and a minimal one", () => {
    expect(ok(valid)).toBe(true);
    expect(ok({ body: "x", url: "https://shop.test/" })).toBe(true);
  });

  // [path, max, multi-line?]
  const TEXT_FIELDS: [string, number, boolean][] = [
    ["body", COMMENT_LIMITS.body, true],
    ["url", COMMENT_LIMITS.url, false],
    ["pageTitle", COMMENT_LIMITS.pageTitle, false],
    ["anchor.selector", COMMENT_LIMITS.selector, false],
    ["anchor.xpath", COMMENT_LIMITS.xpath, false],
    ["anchor.textSnippet", COMMENT_LIMITS.textSnippet, true],
    ["userAgent", COMMENT_LIMITS.userAgent, false],
    ["consoleLogs.0.message", COMMENT_LIMITS.consoleMessage, true],
    ["consoleLogs.0.source", COMMENT_LIMITS.consoleSource, false],
    ["metadata.plan", COMMENT_LIMITS.metadataValue, false],
  ];

  describe.each(TEXT_FIELDS)("%s", (path, max, multi) => {
    it(`accepts ${max} characters and refuses ${max + 1}`, () => {
      // The URL itself is parsed by the service (400 there); the schema only bounds the text.
      expect(ok(withField(path, "x".repeat(max)))).toBe(true);
      expect(ok(withField(path, "x".repeat(max + 1)))).toBe(false);
    });
    it("refuses empty and whitespace-only", () => {
      expect(ok(withField(path, ""))).toBe(false);
      expect(ok(withField(path, "   "))).toBe(false);
    });
    it.each([
      ["NUL", "a\u0000b"],
      ["ESC", "a\u001bb"],
      ["C1", "a\u0085b"],
      ["lone surrogate", "a\ud800b"],
      ["RLO", "a\u202eb"],
      ["FSI", "a\u2068b"],
    ])("refuses %s", (_, bad) => {
      expect(ok(withField(path, bad))).toBe(false);
    });
    it(multi ? "accepts newlines and tabs" : "refuses newlines and tabs", () => {
      expect(ok(withField(path, "a\nb"))).toBe(multi);
      expect(ok(withField(path, "a\tb"))).toBe(multi);
    });
  });

  it("url: the length limit of 2048 holds for a real URL", () => {
    const at = (n: number) => `https://shop.test/${"a".repeat(n - "https://shop.test/".length)}`;
    expect(ok(withField("url", at(2048)))).toBe(true);
    expect(ok(withField("url", at(2049)))).toBe(false);
  });

  it("refuses unknown keys at every level", () => {
    expect(ok({ ...valid, extra: 1 })).toBe(false);
    expect(ok(withField("anchor.extra", 1))).toBe(false);
    expect(ok(withField("viewport.extra", 1))).toBe(false);
    expect(ok(withField("consoleLogs.0.extra", 1))).toBe(false);
  });

  it("refuses half an anchor and half a viewport", () => {
    for (const key of Object.keys(anchor)) {
      const { [key as keyof typeof anchor]: _, ...rest } = anchor;
      expect(ok({ ...valid, anchor: rest })).toBe(false);
    }
    for (const key of Object.keys(viewport)) {
      const { [key as keyof typeof viewport]: _, ...rest } = viewport;
      expect(ok({ ...valid, viewport: rest })).toBe(false);
    }
  });

  it.each([
    ["anchor.offsetX", -0.01, 1.01],
    ["anchor.offsetY", -0.01, 1.01],
    ["viewport.w", 0, 20_001],
    ["viewport.h", 0, 20_001],
    ["viewport.dpr", 0.09, 10.01],
    ["viewport.scrollX", -10_000_001, 10_000_001],
    ["viewport.scrollY", -10_000_001, 10_000_001],
  ])("%s: bounds", (path, low, high) => {
    expect(ok(withField(path, low))).toBe(false);
    expect(ok(withField(path, high))).toBe(false);
  });

  it("refuses non-finite and non-integer numbers", () => {
    for (const path of ["anchor.offsetX", "viewport.w", "viewport.dpr", "viewport.scrollY"]) {
      expect(ok(withField(path, Number.NaN))).toBe(false);
      expect(ok(withField(path, Number.POSITIVE_INFINITY))).toBe(false);
      expect(ok(withField(path, "1"))).toBe(false);
    }
    expect(ok(withField("viewport.w", 10.5))).toBe(false);
    expect(ok(withField("viewport.scrollX", 1.5))).toBe(false);
    expect(ok(withField("metadata.n", Number.POSITIVE_INFINITY))).toBe(false);
    expect(ok(withField("metadata.n", Number.NaN))).toBe(false);
  });

  it("console logs: at most 50 entries, known levels, ISO times, at most 16 384 bytes", () => {
    const entry = { level: "log", message: "m" };
    expect(ok({ ...valid, consoleLogs: Array(50).fill(entry) })).toBe(true);
    expect(ok({ ...valid, consoleLogs: Array(51).fill(entry) })).toBe(false);
    expect(ok(withField("consoleLogs.0.level", "fatal"))).toBe(false);
    expect(ok(withField("consoleLogs.0.at", "yesterday"))).toBe(false);
    const big = { level: "log", message: "x".repeat(400) };
    // 50 × ~430 bytes > 16 384.
    expect(ok({ ...valid, consoleLogs: Array(50).fill(big) })).toBe(false);
    expect(ok({ ...valid, consoleLogs: Array(30).fill(big) })).toBe(true);
  });

  it("metadata: at most 20 keys, key pattern, value types, at most 4096 bytes", () => {
    const keys = (n: number) =>
      Object.fromEntries(Array.from({ length: n }, (_, i) => [`k${i}`, i]));
    expect(ok({ ...valid, metadata: keys(20) })).toBe(true);
    expect(ok({ ...valid, metadata: keys(21) })).toBe(false);
    for (const bad of ["", "has space", "a/b", "x".repeat(41), "ünï"]) {
      expect(ok({ ...valid, metadata: { [bad]: 1 } })).toBe(false);
    }
    expect(ok({ ...valid, metadata: { "a.b-c_D9": 1 } })).toBe(true);
    expect(ok(withField("metadata.obj", { nested: 1 }))).toBe(false);
    expect(ok(withField("metadata.arr", [1]))).toBe(false);
    const big = Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`k${i}`, "x".repeat(480)]));
    expect(ok({ ...valid, metadata: big })).toBe(false);
  });

  it("metadata: __proto__, constructor and prototype are refused, not dropped (review L7)", () => {
    for (const key of ["__proto__", "constructor", "prototype"]) {
      const raw = JSON.parse(`{"body":"a","url":"https://shop.test/","metadata":{"${key}":"x"}}`);
      expect(createCommentBody.safeParse(raw).success, key).toBe(false);
    }
    expect(ok({ ...valid, metadata: { toString: "z", proto: 1 } })).toBe(true);
  });

  it("the worst valid create body stays under the 64 kB request cap", () => {
    const worst = {
      body: "€".repeat(COMMENT_LIMITS.body),
      url: `https://shop.test/${"a".repeat(2048 - 18)}`,
      pageTitle: "x".repeat(300),
      anchor: {
        ...anchor,
        selector: "x".repeat(1000),
        xpath: "x".repeat(1000),
        textSnippet: "x".repeat(500),
      },
      viewport,
      userAgent: "x".repeat(500),
      consoleLogs: Array(36).fill({ level: "debug", message: "x".repeat(420) }),
      metadata: Object.fromEntries(
        Array.from({ length: 8 }, (_, i) => [`k${i}`.padEnd(40, "k"), "x".repeat(450)]),
      ),
    };
    expect(ok(worst)).toBe(true);
    expect(new TextEncoder().encode(JSON.stringify(worst)).length).toBeLessThan(64 * 1024);
  });
});

describe("updateCommentBody and replyBody", () => {
  it("needs at least one field and refuses unknown keys", () => {
    expect(updateCommentBody.safeParse({}).success).toBe(false);
    expect(updateCommentBody.safeParse({ status: "resolved", extra: 1 }).success).toBe(false);
    expect(updateCommentBody.safeParse({ assigneeId: null }).success).toBe(true);
    expect(updateCommentBody.safeParse({ status: "closed" }).success).toBe(false);
    expect(updateCommentBody.safeParse({ assigneeId: "bad id!" }).success).toBe(false);
  });

  it.each([["body", COMMENT_LIMITS.body]])(
    "%s: limit, control and bidi characters in update and reply",
    (_, max) => {
      for (const schema of [updateCommentBody, replyBody]) {
        expect(schema.safeParse({ body: "x".repeat(max) }).success).toBe(true);
        expect(schema.safeParse({ body: "x".repeat(max + 1) }).success).toBe(false);
        expect(schema.safeParse({ body: "a\u0000b" }).success).toBe(false);
        expect(schema.safeParse({ body: "a\u202eb" }).success).toBe(false);
        expect(schema.safeParse({ body: "a\udfffb" }).success).toBe(false);
        expect(schema.safeParse({ body: " " }).success).toBe(false);
      }
      expect(replyBody.safeParse({ body: "x", extra: 1 }).success).toBe(false);
    },
  );
});

describe("listCommentsQuery and peopleQuery", () => {
  const q = (query: Record<string, string>) => listCommentsQuery.safeParse(query);

  it("status is a comma list of the three", () => {
    expect(q({ status: "open,resolved" }).data?.status).toEqual(["open", "resolved"]);
    expect(q({ status: "open,closed" }).success).toBe(false);
    expect(q({ status: "" }).success).toBe(false);
  });

  it("author and assignee forms", () => {
    expect(q({ author: "me" }).success).toBe(true);
    expect(q({ author: "api_key:abc" }).data?.author).toEqual({ type: "api_key", id: "abc" });
    expect(q({ author: "robot:abc" }).success).toBe(false);
    expect(q({ assignee: "none" }).success).toBe(true);
    expect(q({ assignee: "bad id" }).success).toBe(false);
  });

  it("q: 2–100 characters, single line", () => {
    expect(q({ q: "a" }).success).toBe(false);
    expect(q({ q: "ab" }).success).toBe(true);
    expect(q({ q: "x".repeat(100) }).success).toBe(true);
    expect(q({ q: "x".repeat(101) }).success).toBe(false);
    expect(q({ q: "a\nb" }).success).toBe(false);
    expect(q({ q: "a\u202eb" }).success).toBe(false);
  });

  it("since: an ISO instant up to six fraction digits, at most 40 characters", () => {
    expect(q({ since: "2026-11-27T10:00:00Z" }).data?.since).toBe("2026-11-27T10:00:00Z");
    expect(q({ since: "2026-11-27T10:00:00.123456+04:00" }).success).toBe(true);
    expect(q({ since: "2026-11-27" }).success).toBe(false);
    expect(q({ since: "2026-02-30T10:00:00Z" }).success).toBe(false);
    expect(q({ since: "yesterday" }).success).toBe(false);
    expect(q({ since: `2026-11-27T10:00:00.${"1".repeat(30)}Z` }).success).toBe(false);
  });

  it("url, cursor and limit bounds; unknown parameters refused", () => {
    expect(q({ url: "x".repeat(2049) }).success).toBe(false);
    expect(q({ url: "https://a.test/\u0000" }).success).toBe(false);
    expect(q({ cursor: "x".repeat(201) }).success).toBe(false);
    expect(q({ limit: "0" }).success).toBe(false);
    expect(q({ limit: "101" }).success).toBe(false);
    expect(q({ limit: "100" }).success).toBe(true);
    expect(q({ match: "fuzzy" }).success).toBe(false);
    expect(q({ other: "1" }).success).toBe(false);
  });

  it("people: q single line ≤ 80, limit 1–20", () => {
    expect(peopleQuery.safeParse({ q: "x".repeat(80) }).success).toBe(true);
    expect(peopleQuery.safeParse({ q: "x".repeat(81) }).success).toBe(false);
    expect(peopleQuery.safeParse({ q: "a\u0007" }).success).toBe(false);
    expect(peopleQuery.safeParse({ limit: "21" }).success).toBe(false);
    expect(peopleQuery.safeParse({ limit: "20" }).success).toBe(true);
    expect(peopleQuery.safeParse({ id: "user:u_1" }).data?.id).toEqual({ type: "user", id: "u_1" });
    expect(peopleQuery.safeParse({ id: "guest:g-2" }).data?.id).toEqual({
      type: "guest",
      id: "g-2",
    });
    expect(peopleQuery.safeParse({ id: "api_key:k" }).success).toBe(false);
    expect(peopleQuery.safeParse({ id: "user:a/b" }).success).toBe(false);
  });
});

describe("screenshots (screenshots design §3.1)", () => {
  const id = "abcdefghijklmnopqrst";
  const base = { body: "x", url: "https://a.test/" };

  it("createCommentBody takes an optional screenshot with highlight and point", () => {
    expect(
      createCommentBody.safeParse({
        ...base,
        screenshot: {
          uploadId: id,
          highlight: { x: 0, y: 0, w: 1, h: 1 },
          point: { x: 1, y: 0 },
        },
      }).success,
    ).toBe(true);
    expect(createCommentBody.safeParse({ ...base, screenshot: { uploadId: id } }).success).toBe(
      true,
    );
  });

  it.each([
    ["no uploadId", {}],
    ["a bad id", { uploadId: "a b" }],
    ["an unknown key", { uploadId: id, at: 1 }],
    [
      "a highlight past the right edge",
      { uploadId: id, highlight: { x: 0.9, y: 0, w: 0.2, h: 0.1 } },
    ],
    ["a highlight past the bottom", { uploadId: id, highlight: { x: 0, y: 0.5, w: 0.1, h: 0.6 } }],
    ["a zero-width highlight", { uploadId: id, highlight: { x: 0, y: 0, w: 0, h: 0.1 } }],
    ["a negative coordinate", { uploadId: id, highlight: { x: -0.1, y: 0, w: 0.1, h: 0.1 } }],
    [
      "a highlight with an extra key",
      { uploadId: id, highlight: { x: 0, y: 0, w: 1, h: 1, z: 0 } },
    ],
    ["a point above 1", { uploadId: id, point: { x: 1.01, y: 0 } }],
    ["a point with a string", { uploadId: id, point: { x: "0", y: 0 } }],
  ])("refuses %s", (_, screenshot) => {
    expect(screenshotInput.safeParse(screenshot).success).toBe(false);
    expect(createCommentBody.safeParse({ ...base, screenshot }).success).toBe(false);
  });

  it("allows the 0.0001 rounding slack at the edges", () => {
    expect(highlightSchema.safeParse({ x: 0.5, y: 0.5, w: 0.50005, h: 0.50005 }).success).toBe(
      true,
    );
    expect(highlightSchema.safeParse({ x: 0.5, y: 0.5, w: 0.5002, h: 0.5 }).success).toBe(false);
  });

  it("Comment.screenshot is part of the type", () => {
    const shot: Comment["screenshot"] = {
      id,
      url: "https://o.test/api/v1/attachments/x",
      contentType: "image/webp",
      width: 1,
      height: 1,
      size: 1,
      highlight: null,
      point: null,
      createdAt: "2026-11-22T00:00:00.000Z",
    };
    expect(shot?.contentType).toBe("image/webp");
    expect(SCREENSHOT_LIMITS).toMatchObject({ maxBytes: 2_097_152, maxPixels: 8_388_608 });
  });
});
