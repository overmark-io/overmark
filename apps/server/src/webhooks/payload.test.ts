import { WEBHOOK_LIMITS } from "@overmark/shared/limits";
import { describe, expect, it } from "vitest";
import type { DomainEvent } from "../events";
import type { CommentView, ReplyView } from "../services/comments/serialize";
import {
  commentPayload,
  type EventPayload,
  replyPayload,
  serializePayload,
  testPayload,
  webhookEventOf,
} from "./payload";

// MCP and webhooks design §3.3 (database-free parts; W3/W4 cover the reads).

const base = {
  id: "e1",
  at: "2026-11-27T10:15:02.123456Z",
  organizationId: "o1",
  projectId: "p1",
  commentId: "c1",
  actor: { type: "user" as const, id: "u1", name: "Ada" },
};

const row = (over: Partial<CommentView> = {}): CommentView =>
  ({
    id: "c1",
    projectId: "p1",
    authorType: "guest",
    authorId: "g1",
    authorName: "Sam",
    authorUserName: null,
    body: "Button overlaps @[user:u1] and @[user:gone]",
    status: "open",
    assigneeUserId: null,
    assigneeName: null,
    url: "https://shop.example.com/cart?x=1",
    pageTitle: null,
    selector: null,
    xpath: null,
    textSnippet: null,
    offsetX: null,
    offsetY: null,
    viewportW: null,
    viewportH: null,
    dpr: null,
    scrollX: null,
    scrollY: null,
    userAgent: null,
    consoleLogs: [{ level: "error", message: "secret token in a log" }],
    metadata: {},
    shotId: null,
    shotWidth: null,
    shotHeight: null,
    replyCount: 0,
    createdAt: new Date("2026-11-27T10:00:00Z"),
    createdAtExact: "2026-11-27T10:00:00.000000Z",
    lastActivityAtExact: "2026-11-27T10:15:02.123456Z",
    resolvedAt: null,
    ...over,
  }) as unknown as CommentView;

const ada = { type: "user" as const, id: "u1", name: "Ada", staff: true };

describe("webhook payloads", () => {
  it("map domain events to the six webhook events", () => {
    const of = (e: Partial<DomainEvent>) => webhookEventOf({ ...base, ...e } as DomainEvent);
    expect(of({ type: "comment.created" })).toBe("comment.created");
    expect(of({ type: "comment.updated", fields: ["body"] })).toBe("comment.updated");
    expect(of({ type: "comment.status_changed", from: "open", to: "resolved" })).toBe(
      "comment.updated",
    );
    expect(of({ type: "comment.assigned", from: null, to: "u1", cause: "assign" })).toBe(
      "comment.updated",
    );
    expect(of({ type: "comment.deleted" })).toBe("comment.deleted");
    expect(of({ type: "reply.deleted", replyId: "r1" })).toBe("reply.deleted");
    expect(of({ type: "comment.mentioned", replyId: null, mentioned: [] })).toBeNull();
  });

  it("render known mentions as @Name, keep unknown tokens, count console logs without content", () => {
    const p = commentPayload(row(), [ada], "https://overmark.example.com");
    expect(p.text).toBe("Button overlaps @Ada and @[user:gone]");
    expect(p.body).toBe("Button overlaps @[user:u1] and @[user:gone]");
    expect(p.mentions).toEqual([{ type: "user", id: "u1", name: "Ada" }]);
    expect(p.consoleLogCount).toBe(1);
    expect(JSON.stringify(p)).not.toContain("secret token");
    expect(p.author).toEqual({ type: "guest", id: "g1", name: "Sam" });
    expect(p.links).toEqual({
      dashboard: "https://overmark.example.com/c/c1",
      site: "https://shop.example.com/cart?x=1#overmark-thread=c1",
    });
    expect(p.element).toBeNull();
    expect(p.screenshot).toBeNull();
    const shot = commentPayload(
      row({ shotId: "a1", shotWidth: 2560, shotHeight: 1600 } as Partial<CommentView>),
      [],
      "https://o.test",
    );
    expect(shot.screenshot).toEqual({
      url: "https://o.test/api/v1/attachments/a1",
      width: 2560,
      height: 1600,
    });
  });

  it("use a user's current name, a guest's snapshot", () => {
    const p = commentPayload(
      row({
        authorType: "user",
        authorId: "u2",
        authorName: "Old",
        authorUserName: "New",
      } as Partial<CommentView>),
      [],
      "https://o.test",
    );
    expect(p.author.name).toBe("New");
    const r = replyPayload(
      {
        id: "r1",
        commentId: "c1",
        authorType: "api_key",
        authorId: "k1",
        authorName: "Claude",
        authorUserName: null,
        body: "Fixed",
        createdAt: new Date("2026-11-27T11:00:00Z"),
        editedAt: null,
      } as unknown as ReplyView,
      [],
    );
    expect(r).toMatchObject({
      id: "r1",
      text: "Fixed",
      author: { type: "api_key", name: "Claude" },
      editedAt: null,
    });
  });

  it("over 64 KiB, cut comment and reply text/body to 2 000 characters and mark them", () => {
    const long = "é".repeat(30_000);
    const payload: EventPayload = {
      type: "reply.created",
      timestamp: base.at,
      data: {
        eventId: "e1",
        organization: { id: "o1", name: "O" },
        project: { id: "p1", name: "P" },
        actor: base.actor,
        comment: {
          ...commentPayload(row({ body: long } as Partial<CommentView>), [], "https://o.test"),
        },
        reply: {
          id: "r1",
          text: long,
          body: long,
          mentions: [],
          author: { type: "user", id: "u1", name: "Ada" },
          createdAt: base.at,
          editedAt: null,
        },
        changes: [],
      },
    };
    const out = serializePayload(payload);
    expect(Buffer.byteLength(out)).toBeLessThanOrEqual(WEBHOOK_LIMITS.payloadMaxBytes);
    const parsed = JSON.parse(out) as EventPayload;
    expect(Array.from(parsed.data.comment.body)).toHaveLength(2000);
    expect(parsed.data.comment.truncated).toBe(true);
    expect(
      parsed.data.reply && "truncated" in parsed.data.reply && parsed.data.reply.truncated,
    ).toBe(true);
    // Small payloads are untouched.
    const small = {
      ...payload,
      data: { ...payload.data, comment: commentPayload(row(), [], "https://o.test"), reply: null },
    };
    expect(serializePayload(small)).toBe(JSON.stringify(small));
  });

  it("the test payload", () => {
    const p = testPayload({ id: "p1", name: "Shop" }, "w1", new Date("2026-11-27T10:00:00Z"));
    expect(p).toEqual({
      type: "webhook.test",
      timestamp: "2026-11-27T10:00:00.000Z",
      data: {
        project: { id: "p1", name: "Shop" },
        endpoint: { id: "w1" },
        message: "Test from Overmark",
      },
    });
    expect(serializePayload(p)).toBe(JSON.stringify(p));
  });
});
