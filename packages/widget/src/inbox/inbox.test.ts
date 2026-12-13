import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fail } from "../test/fakes";
import { comment, partDeps } from "../test/part";
import { BACKGROUND_MS, createInbox } from "./inbox";

// Widget design §8: counts and their schedule (§8.4), lists, jumps (§8.3).

const counts = (total: number) => ({ mine: total, following: 0, mentions: 0, total });

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("counts", () => {
  it("background: one request per 120 s while active; none after 10 idle minutes", async () => {
    let n = 0;
    const t = partDeps({
      "GET /inbox/counts": () => {
        n++;
        return counts(0);
      },
    });
    const inbox = createInbox(t.deps);
    inbox.start();
    for (let i = 0; i < 5; i++) {
      t.advance(BACKGROUND_MS);
      await vi.advanceTimersByTimeAsync(BACKGROUND_MS);
    }
    // 10 minutes since the last input: the 5th tick is at exactly 10 min and is skipped.
    expect(n).toBe(4);
    for (let i = 0; i < 5; i++) {
      t.advance(BACKGROUND_MS);
      await vi.advanceTimersByTimeAsync(BACKGROUND_MS);
    }
    expect(n).toBe(4);
    inbox.stop();
  });

  it("skips its own request when another tab just shared counts", async () => {
    let n = 0;
    const t = partDeps({
      "GET /inbox/counts": () => {
        n++;
        return counts(0);
      },
    });
    const inbox = createInbox(t.deps);
    inbox.start();
    t.advance(BACKGROUND_MS - 1000);
    t.receive({ type: "counts", counts: counts(3) });
    expect(t.store.get().inbox.counts?.total).toBe(3);
    t.advance(1000);
    await vi.advanceTimersByTimeAsync(BACKGROUND_MS);
    expect(n).toBe(0);
    inbox.stop();
  });

  it("a change of total reloads once; each answer is shared with other tabs", async () => {
    let total = 1;
    let n = 0;
    const t = partDeps({
      "GET /inbox/counts": () => {
        n++;
        return counts(total);
      },
    });
    const inbox = createInbox(t.deps);
    const changed = vi.fn();
    inbox.onTotalChange(changed);
    await inbox.refreshCounts();
    total = 2;
    await inbox.refreshCounts();
    expect(changed).toHaveBeenCalledTimes(1);
    expect(t.broadcast).toHaveBeenCalledWith({ type: "counts", counts: counts(2) });
    expect(n).toBe(2);
  });

  it("a failed request is not retried in a loop", async () => {
    let n = 0;
    const t = partDeps({
      "GET /inbox/counts": () => {
        n++;
        return fail(503, "busy");
      },
    });
    const inbox = createInbox(t.deps);
    await inbox.refreshCounts();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(n).toBe(1);
  });

  it("soon(): one refresh 2 s after the last write", async () => {
    let n = 0;
    const t = partDeps({
      "GET /inbox/counts": () => {
        n++;
        return counts(0);
      },
    });
    const inbox = createInbox(t.deps);
    inbox.soon();
    inbox.soon();
    await vi.advanceTimersByTimeAsync(1999);
    expect(n).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(n).toBe(1);
  });
});

describe("lists", () => {
  it("loads page one, more with the cursor, and unread only", async () => {
    const queries: unknown[] = [];
    const t = partDeps({
      "GET /inbox": (_b, o) => {
        queries.push(o.query);
        return o.query?.cursor
          ? { items: [comment({ id: "b" })], nextCursor: null }
          : { items: [comment({ id: "a" })], nextCursor: "next" };
      },
    });
    const inbox = createInbox(t.deps);
    await inbox.loadList("mine");
    await inbox.loadList("mine", true);
    expect(t.store.get().inbox.lists.mine.items.map((c) => c.id)).toEqual(["a", "b"]);
    inbox.setUnreadOnly(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(queries.at(-1)).toMatchObject({ list: "mine", unread: "true", limit: 30 });
  });
});

describe("jumps", () => {
  it("this page or another, re-based on the current origin; refuses non-http", () => {
    const t = partDeps({}, "https://prod.test/pricing");
    const inbox = createInbox(t.deps);
    expect(inbox.targetOf(comment({ url: "https://staging.test/pricing" }))).toEqual({
      here: true,
    });
    expect(inbox.targetOf(comment({ url: "https://staging.test/about?x=1" }))).toEqual({
      here: false,
      href: "https://prod.test/about?x=1",
    });
    expect(inbox.targetOf(comment({ url: "javascript:alert(1)" }))).toEqual({
      here: false,
      href: null,
    });
  });

  it("stores the thread to open after the jump, valid 60 s", () => {
    const t = partDeps({});
    const inbox = createInbox(t.deps);
    inbox.jump(comment({ id: "x" }), "https://shop.test/other");
    expect(t.deps.win.location.assign).toHaveBeenCalledWith("https://shop.test/other");
    expect(inbox.takeJump()).toBe("x");
    expect(inbox.takeJump()).toBeNull();
    inbox.jump(comment({ id: "y" }), "https://shop.test/other");
    t.advance(61_000);
    expect(inbox.takeJump()).toBeNull();
  });
});
