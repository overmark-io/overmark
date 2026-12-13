import { describe, expect, it } from "vitest";
import { fail } from "../test/fakes";
import { comment, partDeps } from "../test/part";
import { groupOf, groups, orderOf, patchComment } from "./page";
import { createThreadActions } from "./thread";

// Widget design §6.1 (numbers and groups) and §7.3 (optimistic actions and their failures).

describe("numbers and groups", () => {
  it("numbers by creation, oldest first, stable under status", () => {
    const a = comment({ id: "a", createdAt: "2026-11-16T10:00:02Z" });
    const b = comment({ id: "b", createdAt: "2026-11-16T10:00:01Z", status: "resolved" });
    const c = comment({ id: "c", createdAt: "2026-11-16T10:00:03Z" });
    expect(orderOf(new Map([a, b, c].map((x) => [x.id, x])))).toEqual(["b", "a", "c"]);
  });

  it("groups each thread", () => {
    const anchor = { selector: "#x", xpath: "/html", textSnippet: "x", offsetX: 0, offsetY: 0 };
    expect(groupOf(comment({ exactPage: false, anchor }), "attached")).toBe("other");
    expect(groupOf(comment({ anchor: null }), "none")).toBe("page");
    expect(groupOf(comment({ anchor }), "detached")).toBe("detached");
    expect(groupOf(comment({ anchor }), "hidden")).toBe("hidden");
    expect(groupOf(comment({ anchor }), "attached")).toBe("onPage");
  });

  it("hides resolved threads unless asked", () => {
    const { store } = partDeps({});
    const r = comment({ id: "r", status: "resolved" });
    store.set((s) => ({
      page: { ...s.page, threads: new Map([["r", r]]), order: ["r"] },
    }));
    expect(groups(store.get()).page).toEqual([]);
    store.set((s) => ({ ui: { ...s.ui, showResolved: true } }));
    expect(groups(store.get()).page.map((c) => c.id)).toEqual(["r"]);
  });
});

function withThread(routes: Parameters<typeof partDeps>[0]) {
  const t = partDeps(routes);
  const c = comment();
  t.store.set((s) => ({
    page: { ...s.page, threads: new Map([[c.id, c]]), order: [c.id], loaded: true },
    thread: { ...s.thread, id: c.id, comment: c, replies: [] },
  }));
  return { ...t, actions: createThreadActions(t.deps) };
}

describe("optimistic actions", () => {
  it("status: shown at once, kept on success", async () => {
    const t = withThread({
      "PATCH /comments/c1": () => ({ comment: comment({ status: "resolved" }) }),
    });
    t.actions.setStatus("resolved");
    expect(t.store.get().page.threads.get("c1")?.status).toBe("resolved");
    await new Promise((r) => setTimeout(r, 0));
    expect(t.store.get().thread.comment?.status).toBe("resolved");
    expect(t.announce).toHaveBeenCalledWith("Marked as resolved");
  });

  it("status: rolled back with an inline message on failure; one request at a time", async () => {
    let calls = 0;
    const t = withThread({
      "PATCH /comments/c1": () => {
        calls++;
        return fail(500, "internal");
      },
    });
    t.actions.setStatus("in_progress");
    t.actions.setStatus("resolved");
    await new Promise((r) => setTimeout(r, 0));
    expect(calls).toBe(1);
    expect(t.store.get().page.threads.get("c1")?.status).toBe("open");
    expect(t.store.get().thread.errors.status).toBe("Couldn’t reach Overmark. Try again.");
    expect(t.session.onFailure).toHaveBeenCalled();
  });

  it("403 on a write rolls back and says so", async () => {
    const t = withThread({ "PUT /comments/c1/follow": () => fail(403, "forbidden") });
    t.store.set((s) => ({ thread: { ...s.thread, comment: comment({ following: false }) } }));
    patchComment(t.store, "c1", (x) => ({ ...x, following: false }));
    t.actions.setFollow(true);
    await new Promise((r) => setTimeout(r, 0));
    expect(t.store.get().thread.comment?.following).toBe(false);
    expect(t.store.get().thread.errors.follow).toBe("You can’t do that any more.");
  });

  it("a reply that fails stays as Not sent with the reply message; retry sends it", async () => {
    let fails = true;
    const t = withThread({
      "POST /comments/c1/replies": () => {
        if (fails) return fail(409, "conflict");
        return {
          reply: {
            id: "r1",
            commentId: "c1",
            author: comment().author,
            body: "Hi",
            mentions: [],
            createdAt: "",
            editedAt: null,
            editedBy: null,
            canManage: true,
          },
          comment: comment({ replyCount: 1 }),
        };
      },
    });
    t.actions.reply("Hi");
    await new Promise((r) => setTimeout(r, 0));
    const pending = t.store.get().thread.pending;
    expect(pending).toMatchObject([
      { state: "failed", error: "This thread is full (200 replies)." },
    ]);
    fails = false;
    t.actions.retryReply(pending[0]?.id ?? "");
    await new Promise((r) => setTimeout(r, 0));
    expect(t.store.get().thread.pending).toEqual([]);
    expect(t.store.get().thread.replies?.map((r) => r.id)).toEqual(["r1"]);
    expect(t.store.get().page.threads.get("c1")?.replyCount).toBe(1);
  });

  it("an edit that fails restores the text and returns the message", async () => {
    const t = withThread({ "PATCH /comments/c1": () => fail(400, "validation") });
    const msg = await t.actions.edit(null, "New text");
    expect(msg).toBe("That couldn’t be saved. Check the text and try again.");
    expect(t.store.get().thread.comment?.body).toBe("Hello");
    expect(t.store.get().thread.comment?.editedAt).toBeNull();
  });

  it("404 removes the thread and says it no longer exists", async () => {
    const t = withThread({ "DELETE /comments/c1": () => fail(404, "not_found") });
    await t.actions.remove(null);
    expect(t.store.get().page.threads.has("c1")).toBe(false);
    expect(t.store.get().thread.id).toBeNull();
    expect(t.toast).toHaveBeenCalledWith("That comment no longer exists");
  });

  it("opening marks read up to the activity it displayed", async () => {
    const bodies: unknown[] = [];
    const t = partDeps({
      "GET /comments/c1": () => ({ comment: comment({ unread: true }), replies: [] }),
      "POST /comments/c1/read": (body) => {
        bodies.push(body);
        return { unread: false, lastReadAt: "x" };
      },
    });
    const c = comment({ unread: true });
    t.store.set((s) => ({ page: { ...s.page, threads: new Map([[c.id, c]]), order: [c.id] } }));
    await createThreadActions(t.deps).open("c1", false);
    await new Promise((r) => setTimeout(r, 0));
    expect(bodies).toEqual([{ upTo: c.lastActivityAt }]);
    expect(t.store.get().page.threads.get("c1")?.unread).toBe(false);
  });
});
