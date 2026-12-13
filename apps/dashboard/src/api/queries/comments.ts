import type {
  Comment,
  CommentCounts,
  CommentPage,
  InboxList,
  Person,
  ThreadResponse,
} from "@overmark/shared/types";
import {
  type InfiniteData,
  infiniteQueryOptions,
  type QueryClient,
  queryOptions,
} from "@tanstack/react-query";
import { type CommentsSearch, listQuery } from "../../lib/search";
import { api } from "../client";
import { keys } from "../keys";

// Comments, threads and the inbox (dashboard design §2.3, §6, §7). Lists are cursor-paged
// infinite queries; a thread is always fetched again when it opens. The helpers below keep every
// cached copy of a comment (thread, project lists, inbox lists) in step after a change.

export const LIST_LIMIT = 50;
export const INBOX_LIMIT = 30;

export const commentsQuery = (uid: string, projectId: string, search: CommentsSearch) => {
  const query = listQuery(search);
  return infiniteQueryOptions({
    enabled: Boolean(uid),
    queryKey: keys.comments(uid, projectId, query),
    queryFn: ({ signal, pageParam }) =>
      api<CommentPage>("GET", `/projects/${projectId}/comments`, {
        signal,
        query: { ...query, limit: LIST_LIMIT, cursor: pageParam },
      }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    staleTime: 15_000,
    refetchOnWindowFocus: true,
    // Page one (and the pages loaded since) every 60 s while the tab is visible (§6.1).
    refetchInterval: 60_000,
  });
};

export const countsQuery = (uid: string, projectId: string) =>
  queryOptions({
    enabled: Boolean(uid),
    queryKey: keys.counts(uid, projectId),
    queryFn: ({ signal }) =>
      api<CommentCounts>("GET", `/projects/${projectId}/comments/counts`, { signal }),
    staleTime: 15_000,
    refetchOnWindowFocus: true,
  });

export const threadQuery = (uid: string, commentId: string) =>
  queryOptions({
    enabled: Boolean(uid),
    queryKey: keys.thread(uid, commentId),
    queryFn: ({ signal }) => api<ThreadResponse>("GET", `/comments/${commentId}`, { signal }),
    staleTime: 0,
  });

export const inboxQuery = (uid: string, list: InboxList, unread: boolean) =>
  infiniteQueryOptions({
    enabled: Boolean(uid),
    queryKey: keys.inbox(uid, list, unread),
    queryFn: ({ signal, pageParam }) =>
      api<CommentPage>("GET", "/inbox", {
        signal,
        query: { list, unread: unread ? "true" : undefined, limit: INBOX_LIMIT, cursor: pageParam },
      }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    staleTime: 15_000,
    refetchOnWindowFocus: true,
  });

/** Up to `limit` people of a project matching `q` (names only, never emails). */
/** One person by `user:<id>` / `guest:<id>` from the same list (null: not listed for this caller). */
export const personQuery = (uid: string, projectId: string, ref: string) =>
  queryOptions({
    enabled: Boolean(uid && projectId && ref),
    queryKey: keys.people(uid, projectId, ref, "id"),
    queryFn: ({ signal }) =>
      api<{ people: Person[] }>("GET", `/projects/${projectId}/people`, {
        signal,
        query: { id: ref },
      }).then((r) => r.people[0] ?? null),
    staleTime: 5 * 60_000,
  });

export const peopleQuery = (
  uid: string,
  projectId: string,
  q: string,
  type: "user" | "all",
  limit = 20,
) =>
  queryOptions({
    enabled: Boolean(uid && projectId),
    queryKey: keys.people(uid, projectId, q, `${type}:${limit}`),
    queryFn: ({ signal }) =>
      api<{ people: Person[] }>("GET", `/projects/${projectId}/people`, {
        signal,
        query: { q: q || undefined, limit, type: type === "user" ? "user" : undefined },
      }).then((r) => r.people),
    staleTime: 60_000,
  });

type Pages = InfiniteData<CommentPage, string | undefined>;

const mapPages = (data: Pages | undefined, fn: (items: Comment[]) => Comment[]) =>
  data ? { ...data, pages: data.pages.map((p) => ({ ...p, items: fn(p.items) })) } : data;

/** A comment from any cached list (to show a thread before its own request answers). */
export function findCachedComment(qc: QueryClient, uid: string, id: string): Comment | null {
  for (const prefix of [keys.comments(uid, ""), keys.inbox(uid)]) {
    const all = qc.getQueriesData<Pages>({ queryKey: [prefix[0], prefix[1]] });
    for (const [, data] of all) {
      for (const page of data?.pages ?? []) {
        const hit = page.items.find((c) => c.id === id);
        if (hit) return hit;
      }
    }
  }
  return null;
}

/** Applies `fn` to every cached copy of comment `id`. */
export function patchComment(
  qc: QueryClient,
  uid: string,
  id: string,
  fn: (c: Comment) => Partial<Comment>,
): void {
  qc.setQueryData<ThreadResponse>(keys.thread(uid, id), (d) =>
    d ? { ...d, comment: { ...d.comment, ...fn(d.comment) } } : d,
  );
  for (const list of ["comments", "inbox"]) {
    qc.setQueriesData<Pages>({ queryKey: [uid, list] }, (d) =>
      mapPages(d, (items) => items.map((c) => (c.id === id ? { ...c, ...fn(c) } : c))),
    );
  }
}

/** Takes comment `id` out of every cached list and drops its thread. */
export function removeComment(qc: QueryClient, uid: string, id: string): void {
  for (const list of ["comments", "inbox"]) {
    qc.setQueriesData<Pages>({ queryKey: [uid, list] }, (d) =>
      mapPages(d, (items) => items.filter((c) => c.id !== id)),
    );
  }
  qc.removeQueries({ queryKey: keys.thread(uid, id) });
}

/**
 * After a thread changed on the server: lists and counts of its project, the inbox and its counts
 * are fetched again (pages stay on screen until the new ones arrive).
 */
export function afterThreadChange(
  qc: QueryClient,
  uid: string,
  projectId: string,
  what: { counts?: boolean } = {},
): void {
  void qc.invalidateQueries({ queryKey: keys.comments(uid, projectId) });
  if (what.counts) void qc.invalidateQueries({ queryKey: keys.counts(uid, projectId) });
  void qc.invalidateQueries({ queryKey: keys.inbox(uid) });
  void qc.invalidateQueries({ queryKey: keys.inboxCounts(uid) });
}
