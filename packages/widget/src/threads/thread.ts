import type { Comment, CommentDetail, CommentStatus, Reply } from "@overmark/shared";
import type { PartDeps } from "../app/deps";
import { emptyThread, setThread, type ThreadSlice } from "../app/state";
import * as S from "../core/strings";
import { patchComment, removeComment, upsertComment } from "./page";

// One open thread and what can be done with it (widget design §7.1, §7.3). Every write is
// optimistic, one request per control at a time, rolled back with an inline message on failure.

export interface ThreadActions {
  /** `missing`: the toast when the thread is not visible (a thread link says so, SA9). */
  open(id: string, docked: boolean, missing?: string): Promise<void>;
  close(): void;
  reply(body: string): void;
  retryReply(pendingId: string): void;
  discardReply(pendingId: string): void;
  /** Edit the comment (replyId null) or a reply; resolves to the message on failure. */
  edit(replyId: string | null, body: string): Promise<string | null>;
  remove(replyId: string | null): Promise<string | null>;
  setStatus(status: CommentStatus): void;
  assign(person: { id: string; name: string } | null): void;
  setFollow(follow: boolean): void;
  /** Refetch the open thread (counts changed while it is open). */
  refresh(): Promise<void>;
  /** After the person's own write or mark-read: counts are refreshed 2 s later (§8.4). */
  onActivity(fn: () => void): void;
}

export function createThreadActions(deps: PartDeps): ThreadActions {
  const { store, api } = deps;
  const t = () => store.get().thread;
  let seq = 0;
  const activity: (() => void)[] = [];
  const active = () => {
    for (const fn of activity) fn();
  };

  const setBusy = (key: string, on: boolean) => {
    const busy = { ...t().busy };
    if (on) busy[key] = true;
    else delete busy[key];
    setThread(store, { busy });
  };
  const setError = (key: string, msg: string | null) => {
    const errors = { ...t().errors };
    if (msg) errors[key] = msg;
    else delete errors[key];
    setThread(store, { errors });
  };

  /** A failed write: session consequences, then the inline message; 404 removes the thread. */
  const failed = (id: string, key: string, error: unknown, context?: "reply") => {
    const f = deps.fail(error, "write", context);
    // A reply that is gone: refetch the thread (which says so if the thread is gone too).
    if (f.status === 404 && key.startsWith("reply:")) void fetchDetail(id);
    else if (f.status === 404) {
      gone(id);
      return S.gone;
    }
    if (t().id === id) setError(key, f.text);
    deps.announce(f.text);
    return f.text;
  };

  const gone = (id: string, text: string = S.gone) => {
    removeComment(store, id);
    if (t().id === id) store.set({ thread: emptyThread() });
    deps.toast(text);
  };

  /** Run one request for a control; ignored while that control has one in flight. */
  async function guarded<T>(key: string, fn: () => Promise<T>): Promise<T | undefined> {
    if (t().busy[key]) return undefined;
    setBusy(key, true);
    setError(key, null);
    try {
      return await fn();
    } finally {
      if (t().id) setBusy(key, false);
    }
  }

  async function markRead(c: Comment) {
    if (c.unread !== true) return;
    try {
      await api.request("POST", `/comments/${c.id}/read`, { body: { upTo: c.lastActivityAt } });
      patchComment(store, c.id, (x) =>
        x.lastActivityAt === c.lastActivityAt ? { ...x, unread: false } : x,
      );
      active();
    } catch (error) {
      // Silent; retried at the next open (§7.3).
      deps.fail(error, "read");
    }
  }

  async function fetchDetail(id: string, missing?: string): Promise<boolean> {
    try {
      const res = await api.request<{ comment: CommentDetail; replies: Reply[] }>(
        "GET",
        `/comments/${id}`,
      );
      if (t().id !== id) return false;
      setThread(store, { comment: res.comment, replies: res.replies, error: null });
      upsertComment(store, res.comment);
      void markRead(res.comment);
      return true;
    } catch (error) {
      const f = deps.fail(error, "read");
      if (t().id !== id) return false;
      if (f.status === 404) gone(id, missing);
      else setThread(store, { error: f.text });
      return false;
    }
  }

  const findCopy = (id: string): Comment | null => {
    const s = store.get();
    const fromPage = s.page.threads.get(id);
    if (fromPage) return fromPage;
    for (const k of ["mine", "following", "mentions"] as const) {
      const c = s.inbox.lists[k].items.find((x) => x.id === id);
      if (c) return c;
    }
    return null;
  };

  /**
   * Status, assignee, follow (§7.3): shown at once, one request per control, rolled back with
   * an inline message on failure. `body` is the PATCH body; without it, follow's PUT/DELETE.
   */
  function patch(
    key: "status" | "assign" | "follow",
    next: Partial<Comment>,
    back: Partial<Comment>,
    done?: () => void,
    body: Record<string, unknown> = next,
  ) {
    const id = t().id;
    if (!id) return;
    void guarded(key, async () => {
      patchComment(store, id, (x) => ({ ...x, ...next }));
      try {
        if (key === "follow") {
          await api.request(next.following ? "PUT" : "DELETE", `/comments/${id}/follow`);
        } else {
          const res = await api.request<{ comment: CommentDetail }>("PATCH", `/comments/${id}`, {
            body,
          });
          upsertComment(store, res.comment);
        }
        done?.();
        active();
      } catch (error) {
        patchComment(store, id, (x) => ({ ...x, ...back }));
        failed(id, key, error);
      }
    });
  }

  return {
    async open(id, docked, missing) {
      const copy = findCopy(id);
      const next: ThreadSlice = { ...emptyThread(), id, comment: copy, docked };
      store.set({ thread: next });
      await fetchDetail(id, missing);
    },
    close() {
      store.set({ thread: emptyThread() });
    },
    reply(body) {
      const id = t().id;
      if (!id) return;
      const pending = { id: `p${++seq}`, body, state: "sending" as const, error: null };
      setThread(store, { pending: [...t().pending, pending] });
      void sendReply(id, pending.id);
    },
    retryReply(pendingId) {
      const id = t().id;
      if (!id) return;
      setThread(store, {
        pending: t().pending.map((p) =>
          p.id === pendingId ? { ...p, state: "sending", error: null } : p,
        ),
      });
      void sendReply(id, pendingId);
    },
    discardReply(pendingId) {
      setThread(store, { pending: t().pending.filter((p) => p.id !== pendingId) });
    },
    async edit(replyId, body) {
      const id = t().id;
      const c = t().comment;
      if (!id || !c) return null;
      const key = replyId ? `reply:${replyId}` : "comment";
      const before = replyId ? t().replies?.find((r) => r.id === replyId)?.body : c.body;
      if (before === undefined) return null;
      const editedAt = new Date().toISOString();
      const apply = (text: string, at: string | null) => {
        if (replyId) {
          setThread(store, {
            replies: (t().replies ?? []).map((r) =>
              r.id === replyId ? { ...r, body: text, editedAt: at } : r,
            ),
          });
        } else patchComment(store, id, (x) => ({ ...x, body: text, editedAt: at }));
      };
      const prevEdited = replyId
        ? (t().replies?.find((r) => r.id === replyId)?.editedAt ?? null)
        : c.editedAt;
      apply(body, editedAt);
      let message: string | null = null;
      await guarded(key, async () => {
        try {
          if (replyId) {
            const res = await api.request<{ reply: Reply }>(
              "PATCH",
              `/comments/${id}/replies/${replyId}`,
              {
                body: { body },
              },
            );
            setThread(store, {
              replies: (t().replies ?? []).map((r) => (r.id === replyId ? res.reply : r)),
            });
          } else {
            const res = await api.request<{ comment: CommentDetail }>("PATCH", `/comments/${id}`, {
              body: { body },
            });
            upsertComment(store, res.comment);
          }
        } catch (error) {
          apply(before, prevEdited);
          message = failed(id, key, error, replyId ? "reply" : undefined);
        }
      });
      return message;
    },
    async remove(replyId) {
      const id = t().id;
      if (!id) return null;
      const key = replyId ? `reply:${replyId}` : "comment";
      let message: string | null = null;
      if (replyId) {
        const before = t().replies ?? [];
        setThread(store, { replies: before.filter((r) => r.id !== replyId) });
        patchComment(store, id, (x) => ({ ...x, replyCount: Math.max(0, x.replyCount - 1) }));
        await guarded(key, async () => {
          try {
            await api.request("DELETE", `/comments/${id}/replies/${replyId}`);
            deps.announce(S.replyDeleted);
          } catch (error) {
            setThread(store, { replies: before });
            patchComment(store, id, (x) => ({ ...x, replyCount: x.replyCount + 1 }));
            message = failed(id, key, error);
          }
        });
        return message;
      }
      await guarded(key, async () => {
        try {
          await api.request("DELETE", `/comments/${id}`);
          removeComment(store, id);
          store.set({ thread: emptyThread() });
          deps.announce(S.deleted);
        } catch (error) {
          message = failed(id, key, error);
        }
      });
      return message;
    },
    setStatus(status) {
      const before = t().comment?.status;
      if (!before || before === status) return;
      patch("status", { status }, { status: before }, () => {
        deps.announce(
          status === "resolved"
            ? S.markedResolved
            : before === "resolved"
              ? S.reopened
              : S.statusLabel(status),
        );
      });
    },
    assign(person) {
      const c = t().comment;
      if (c)
        patch("assign", { assignee: person }, { assignee: c.assignee }, undefined, {
          assigneeId: person?.id ?? null,
        });
    },
    setFollow(follow) {
      const c = t().comment;
      if (c && c.following !== null) patch("follow", { following: follow }, { following: !follow });
    },
    async refresh() {
      const id = t().id;
      if (id) await fetchDetail(id);
    },
    onActivity(fn) {
      activity.push(fn);
    },
  };

  async function sendReply(id: string, pendingId: string) {
    const p = t().pending.find((x) => x.id === pendingId);
    if (!p) return;
    try {
      const res = await api.request<{ reply: Reply; comment: Comment }>(
        "POST",
        `/comments/${id}/replies`,
        {
          body: { body: p.body },
          noRetry: true,
        },
      );
      if (t().id === id) {
        setThread(store, {
          replies: [...(t().replies ?? []), res.reply],
          pending: t().pending.filter((x) => x.id !== pendingId),
        });
      }
      upsertComment(store, res.comment);
      deps.announce(S.replySent);
      active();
    } catch (error) {
      const f = deps.fail(error, "write", "reply");
      if (f.status === 404) gone(id);
      else if (t().id === id) {
        setThread(store, {
          pending: t().pending.map((x) =>
            x.id === pendingId ? { ...x, state: "failed", error: f.text } : x,
          ),
        });
      }
    }
  }
}
