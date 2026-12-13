import type { MentionModel } from "@overmark/shared/mention-ranges";
import type {
  Comment,
  CommentDetail,
  CommentStatus,
  MarkReadResponse,
  Reply,
  ReplyCreated,
  ThreadResponse,
} from "@overmark/shared/types";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, isFailure } from "../api/client";
import { keys } from "../api/keys";
import {
  afterThreadChange,
  findCachedComment,
  patchComment,
  removeComment,
  threadQuery,
} from "../api/queries/comments";
import { useSignedInMe } from "../api/queries/me";
import { refreshAccessOn } from "../lib/access";
import { commentErrorText } from "./text";

// One open thread and what can be done with it (dashboard design §6.2, as W §7.3). Status,
// assignee and follow are optimistic, one request per control at a time, rolled back with an
// inline message on failure. Replies appear as pending rows; a failed one keeps its text with
// Retry and Discard. Everything else waits for the server. Opening marks the thread read.

export type Control = "status" | "assign" | "follow" | "comment" | "screenshot" | `reply:${string}`;

export interface PendingReply {
  id: string;
  model: MentionModel;
  body: string;
  state: "sending" | "failed";
  error: string | null;
}

let seq = 0;

/** `deleted`: this person deleted it; `missing`: it turned out gone under them (a 404 on a write). */
export type GoneReason = "deleted" | "missing";

export function useThread(commentId: string, onGone: (reason: GoneReason) => void) {
  const qc = useQueryClient();
  const uid = useSignedInMe().user.id;
  const query = useQuery(threadQuery(uid, commentId));
  const fallback = query.data ? null : findCachedComment(qc, uid, commentId);
  const comment: Comment | CommentDetail | null = query.data?.comment ?? fallback;
  const [busy, setBusy] = useState<Partial<Record<Control, boolean>>>({});
  const [errors, setErrors] = useState<Partial<Record<Control, string>>>({});
  const [pending, setPending] = useState<PendingReply[]>([]);
  const busyRef = useRef(busy);
  busyRef.current = busy;
  const onGoneRef = useRef(onGone);
  onGoneRef.current = onGone;

  const setControl = useCallback((key: Control, on: boolean) => {
    busyRef.current = { ...busyRef.current, [key]: on || undefined };
    setBusy(busyRef.current);
  }, []);
  const setError = useCallback((key: Control, text: string | null) => {
    setErrors((e) => {
      const next = { ...e };
      if (text) next[key] = text;
      else delete next[key];
      return next;
    });
  }, []);

  const projectId = comment?.projectId ?? "";

  const setThread = useCallback(
    (fn: (d: ThreadResponse) => ThreadResponse) => {
      qc.setQueryData<ThreadResponse>(keys.thread(uid, commentId), (d) => (d ? fn(d) : d));
    },
    [qc, uid, commentId],
  );

  /** The thread no longer exists (or is no longer visible): out of every list. */
  const gone = useCallback(
    (reason: GoneReason = "missing") => {
      removeComment(qc, uid, commentId);
      if (projectId) afterThreadChange(qc, uid, projectId, { counts: true });
      onGoneRef.current(reason);
    },
    [qc, uid, commentId, projectId],
  );

  /** A failed write: the inline message, access refreshed on 403/404, a gone thread removed. */
  const failed = useCallback(
    (key: Control, error: unknown, kind: "reply" | "other" = "other") => {
      refreshAccessOn(qc, error);
      if (isFailure(error) && error.status === 404 && !key.startsWith("reply:")) {
        gone();
        return null;
      }
      const text = commentErrorText(error, kind);
      setError(key, text);
      return text;
    },
    [qc, gone, setError],
  );

  // Mark read once the thread's own answer is in (§6.2), once per activity time.
  const marked = useRef(new Set<string>());
  const detail = query.data?.comment;
  useEffect(() => {
    if (detail?.unread !== true) return;
    const key = `${detail.id}:${detail.lastActivityAt}`;
    if (marked.current.has(key)) return;
    marked.current.add(key);
    const at = detail.lastActivityAt;
    api<MarkReadResponse>("POST", `/comments/${detail.id}/read`, { body: { upTo: at } })
      .then((r) => {
        patchComment(qc, uid, detail.id, (c) =>
          c.lastActivityAt === at ? { unread: r.unread } : {},
        );
        void qc.invalidateQueries({ queryKey: keys.inboxCounts(uid) });
      })
      .catch(() => {
        // Silent; tried again at the next open (W §7.3).
        marked.current.delete(key);
      });
  }, [detail, qc, uid]);

  /** Status, assignee, follow: shown at once, rolled back on failure (§2.3). */
  const optimistic = useCallback(
    async (
      key: "status" | "assign" | "follow",
      next: Partial<Comment>,
      back: Partial<Comment>,
      send: () => Promise<{ comment?: CommentDetail } | unknown>,
    ) => {
      if (busyRef.current[key] || !projectId) return;
      setControl(key, true);
      setError(key, null);
      patchComment(qc, uid, commentId, () => next);
      try {
        const res = (await send()) as { comment?: CommentDetail } | undefined;
        if (res?.comment) {
          const fresh = res.comment;
          setThread((d) => ({ ...d, comment: fresh }));
          patchComment(qc, uid, commentId, () => fresh);
        }
        afterThreadChange(qc, uid, projectId, { counts: key === "status" });
      } catch (error) {
        patchComment(qc, uid, commentId, () => back);
        failed(key, error);
      } finally {
        setControl(key, false);
      }
    },
    [qc, uid, commentId, projectId, setControl, setError, setThread, failed],
  );

  const setStatus = (status: CommentStatus) => {
    if (!comment || comment.status === status) return;
    void optimistic("status", { status }, { status: comment.status }, () =>
      api("PATCH", `/comments/${commentId}`, { body: { status } }),
    );
  };

  const assign = (person: { id: string; name: string } | null) => {
    if (!comment || (comment.assignee?.id ?? null) === (person?.id ?? null)) return;
    void optimistic("assign", { assignee: person }, { assignee: comment.assignee }, () =>
      api("PATCH", `/comments/${commentId}`, { body: { assigneeId: person?.id ?? null } }),
    );
  };

  const setFollow = (follow: boolean) => {
    if (!comment || comment.following === null) return;
    void optimistic("follow", { following: follow }, { following: !follow }, () =>
      api(follow ? "PUT" : "DELETE", `/comments/${commentId}/follow`),
    );
  };

  const sendReply = useCallback(
    async (p: PendingReply) => {
      try {
        const res = await api<ReplyCreated>("POST", `/comments/${commentId}/replies`, {
          body: { body: p.body },
        });
        setThread((d) => ({
          comment: { ...d.comment, ...res.comment },
          replies: d.replies.some((r) => r.id === res.reply.id)
            ? d.replies
            : [...d.replies, res.reply],
        }));
        patchComment(qc, uid, commentId, () => res.comment);
        setPending((all) => all.filter((x) => x.id !== p.id));
        afterThreadChange(qc, uid, res.comment.projectId);
      } catch (error) {
        refreshAccessOn(qc, error);
        if (isFailure(error) && error.status === 404) {
          gone();
          return;
        }
        const text = commentErrorText(error, "reply");
        setPending((all) =>
          all.map((x) => (x.id === p.id ? { ...x, state: "failed", error: text } : x)),
        );
      }
    },
    [qc, uid, commentId, setThread, gone],
  );

  const reply = (model: MentionModel, body: string) => {
    const p: PendingReply = { id: `p${++seq}`, model, body, state: "sending", error: null };
    setPending((all) => [...all, p]);
    void sendReply(p);
  };
  const retryReply = (id: string) => {
    const p = pending.find((x) => x.id === id);
    if (!p || p.state === "sending") return;
    const again = { ...p, state: "sending" as const, error: null };
    setPending((all) => all.map((x) => (x.id === id ? again : x)));
    void sendReply(again);
  };
  const discardReply = (id: string) => setPending((all) => all.filter((x) => x.id !== id));

  /** Edits the comment (replyId null) or a reply; resolves to the message on failure. */
  const edit = async (replyId: string | null, body: string): Promise<string | null> => {
    const key: Control = replyId ? `reply:${replyId}` : "comment";
    if (busyRef.current[key]) return null;
    setControl(key, true);
    setError(key, null);
    try {
      if (replyId) {
        const res = await api<{ reply: Reply }>(
          "PATCH",
          `/comments/${commentId}/replies/${replyId}`,
          { body: { body } },
        );
        setThread((d) => ({
          ...d,
          replies: d.replies.map((r) => (r.id === replyId ? res.reply : r)),
        }));
      } else {
        const res = await api<{ comment: CommentDetail }>("PATCH", `/comments/${commentId}`, {
          body: { body },
        });
        setThread((d) => ({ ...d, comment: res.comment }));
        patchComment(qc, uid, commentId, () => res.comment);
      }
      if (projectId) afterThreadChange(qc, uid, projectId);
      return null;
    } catch (error) {
      if (replyId && isFailure(error) && error.status === 404) void query.refetch();
      return failed(key, error, replyId ? "reply" : "other") ?? null;
    } finally {
      setControl(key, false);
    }
  };

  /** Deletes the comment (replyId null) or a reply; resolves to the message on failure. */
  const remove = async (replyId: string | null): Promise<string | null> => {
    const key: Control = replyId ? `reply:${replyId}` : "comment";
    if (busyRef.current[key]) return null;
    setControl(key, true);
    setError(key, null);
    try {
      if (replyId) {
        await api("DELETE", `/comments/${commentId}/replies/${replyId}`);
        setThread((d) => ({
          comment: { ...d.comment, replyCount: Math.max(0, d.comment.replyCount - 1) },
          replies: d.replies.filter((r) => r.id !== replyId),
        }));
        patchComment(qc, uid, commentId, (c) => ({ replyCount: Math.max(0, c.replyCount - 1) }));
        if (projectId) afterThreadChange(qc, uid, projectId);
      } else {
        await api("DELETE", `/comments/${commentId}`);
        gone("deleted");
      }
      return null;
    } catch (error) {
      if (replyId && isFailure(error) && error.status === 404) void query.refetch();
      return failed(key, error) ?? null;
    } finally {
      setControl(key, false);
    }
  };

  /**
   * Removes the comment's screenshot (screenshots design §3.7); resolves to the message on
   * failure. A 404 here means the screenshot is already gone (or the thread is): the thread is
   * fetched again, which tells which.
   */
  const removeScreenshot = async (): Promise<string | null> => {
    if (busyRef.current.screenshot) return null;
    setControl("screenshot", true);
    try {
      await api("DELETE", `/comments/${commentId}/screenshot`);
    } catch (error) {
      refreshAccessOn(qc, error);
      if (!(isFailure(error) && error.status === 404)) {
        setControl("screenshot", false);
        return commentErrorText(error, "other");
      }
      void query.refetch();
    }
    setThread((d) => ({ ...d, comment: { ...d.comment, screenshot: null } }));
    patchComment(qc, uid, commentId, () => ({ screenshot: null }));
    if (projectId) afterThreadChange(qc, uid, projectId);
    setControl("screenshot", false);
    return null;
  };

  return {
    query,
    comment,
    detail: query.data?.comment ?? null,
    replies: query.data?.replies ?? null,
    busy,
    errors,
    pending,
    setStatus,
    assign,
    setFollow,
    reply,
    retryReply,
    discardReply,
    edit,
    remove,
    removeScreenshot,
    clearError: (key: Control) => setError(key, null),
  };
}

export type ThreadState = ReturnType<typeof useThread>;
