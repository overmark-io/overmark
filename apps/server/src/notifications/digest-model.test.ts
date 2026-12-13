import { describe, expect, it } from "vitest";
import { headerText } from "./digest";
import {
  buildModel,
  type CommentFacts,
  excerpt,
  isSingle,
  type LiveItem,
  MAX_THREADS,
  type ModelInput,
  pageOf,
  updateCount,
} from "./digest-model";

// Notifications design §2.3 steps 6–8 and §10.1: the pure part of building a digest.

const AT = "2026-11-26T10:00:00.000Z";

const comment = (id: string, body = `Body of ${id}`): CommentFacts => ({
  id,
  status: "open",
  body,
  url: `https://shop.test/${id}`,
  pageTitle: null,
  hasScreenshot: false,
});

const item = (
  commentId: string,
  reason: LiveItem["reason"],
  replyId: string | null = null,
  at = AT,
): LiveItem => ({ commentId, reason, replyId, actorName: "Ada", at });

function input(items: LiveItem[], comments: CommentFacts[], extra: Partial<ModelInput> = {}) {
  return {
    recipient: { kind: "user" as const },
    projectName: "Shop",
    publicUrl: "https://feedback.test",
    unsubscribeUrl: "https://feedback.test/unsubscribe?token=t",
    items,
    comments: new Map(comments.map((c) => [c.id, c])),
    replies: new Map([["r1", { body: "A reply" }]]),
    mentions: new Map(),
    ...extra,
  } satisfies ModelInput;
}

describe("buildModel", () => {
  it("keeps the highest reason per body: assigned > mention > resolved > reply > new_comment", () => {
    const model = buildModel(
      input(
        [
          item("c1", "new_comment"),
          item("c1", "mention"),
          item("c1", "assigned"),
          item("c1", "resolved"),
        ],
        [comment("c1")],
      ),
    );
    expect(model?.threads[0]?.lines.map((l) => l.reason)).toEqual(["assigned"]);
    expect(model && isSingle(model)).toBe(true);
  });

  it("a mention and a reply on the same body make one line (mention)", () => {
    const model = buildModel(
      input([item("c1", "reply", "r1"), item("c1", "mention", "r1")], [comment("c1")]),
    );
    expect(model?.threads[0]?.lines).toEqual([
      expect.objectContaining({ reason: "mention", excerpt: "A reply" }),
    ]);
  });

  it("separate bodies of a thread are separate lines", () => {
    const model = buildModel(
      input([item("c1", "new_comment"), item("c1", "reply", "r1")], [comment("c1")]),
    );
    expect(model?.threads).toHaveLength(1);
    expect(model?.threads[0]?.lines.map((l) => l.reason)).toEqual(["new_comment", "reply"]);
    expect(model && isSingle(model)).toBe(false);
    expect(model && updateCount(model)).toBe(2);
  });

  it(`caps at ${MAX_THREADS} threads and counts the rest as more`, () => {
    const comments = Array.from({ length: 51 }, (_, i) => comment(`c${i}`));
    const model = buildModel(
      input(
        comments.map((c) => item(c.id, "new_comment")),
        comments,
      ),
    );
    expect(model?.threads).toHaveLength(50);
    expect(model?.more).toBe(1);
    expect(model && updateCount(model)).toBe(51);
  });

  it("drops items whose comment or reply is not visible; nothing left → null", () => {
    expect(buildModel(input([item("gone", "reply")], [comment("c1")]))).toBeNull();
    expect(buildModel(input([item("c1", "reply", "r-gone")], [comment("c1")]))).toBeNull();
  });

  it("links: dashboard and manage for users, neither for guests; site link from the URL", () => {
    const user = buildModel(input([item("c1", "reply", "r1")], [comment("c1")]));
    expect(user?.threads[0]?.dashboardUrl).toBe("https://feedback.test/c/c1");
    expect(user?.threads[0]?.page.siteUrl).toBe("https://shop.test/c1#overmark-thread=c1");
    expect(user?.manageUrl).toBe("https://feedback.test/account/notifications");
    const guest = buildModel(
      input([item("c1", "reply", "r1")], [comment("c1")], { recipient: { kind: "guest" } }),
    );
    expect(guest?.threads[0]?.dashboardUrl).toBeNull();
    expect(guest?.manageUrl).toBeNull();
    expect(guest?.inboxUrl).toBeNull();
  });

  it("shows visible mentions as @Name and leaves other tokens literal", () => {
    const model = buildModel(
      input([item("c1", "mention")], [comment("c1", "Hi @[user:u1] and @[user:u2]")], {
        mentions: new Map([["c1", [{ type: "user", id: "u1", name: "Grace", staff: true }]]]),
      }),
    );
    expect(model?.threads[0]?.lines[0]?.excerpt).toBe("Hi @Grace and @[user:u2]");
  });
});

describe("excerpt", () => {
  it("keeps short text and cuts long text at a word with …", () => {
    expect(excerpt("short")).toBe("short");
    const long = `${"word ".repeat(200)}end`;
    const cut = excerpt(long);
    expect([...cut].length).toBeLessThanOrEqual(601);
    expect(cut.endsWith("word…")).toBe(true);
    expect(excerpt("x".repeat(700)).length).toBe(601);
  });
});

describe("pageOf (review R4)", () => {
  it("names the page by host and path; the site link keeps query and fragment", () => {
    const page = pageOf("https://shop.test/a?order=42#step-2", null, "c1");
    expect(page.display).toBe("shop.test/a");
    expect(page.siteUrl).toContain("order=42");
  });

  it("drops query and fragment from an address it cannot normalise", () => {
    expect(pageOf("weird://shop.test/a?token=secret#x", null, "c1").display).not.toContain(
      "secret",
    );
  });
});

describe("List-Id display text (review R7)", () => {
  it("strips what could break out of the quoted string", () => {
    expect(headerText("Shop\\")).toBe("Shop");
    expect(headerText('A "B" <c>\r\nD')).not.toMatch(/["<>\r\n\\]/);
    expect(`"${headerText("Shop\\")}"`).toBe('"Shop"');
  });
});
