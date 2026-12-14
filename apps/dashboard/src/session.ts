import type { MeResponse } from "@overmark/shared/types";
import { QueryClient } from "@tanstack/react-query";
import { clearPendingInvite } from "./account/pending-invite";
import * as authApi from "./api/auth";
import { type ApiFailure, isFailure, setUnauthenticatedHandler } from "./api/client";
import { keys } from "./api/keys";
import { meQuery } from "./api/queries/me";
import { clearCurrentOrg } from "./lib/current-org";
import { clearStoredNext } from "./lib/next";
import { clearPlanHint } from "./lib/plan-hint";

// The session (dashboard design §2.7, §10.3). The HttpOnly cookie is the only credential; the
// dashboard stores nothing about it and learns who it is from `/me`. Sign-out, a 401 anywhere
// and a different account all clear the cache; other tabs hear about it on a BroadcastChannel.

export function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        retry: (count, error) =>
          count < 1 && isFailure(error) && (error.code === "network" || error.code === "busy"),
        refetchOnWindowFocus: false,
        gcTime: 5 * 60_000,
      },
      mutations: { retry: false },
    },
  });
}

type Message = { type: "signed-out" } | { type: "signed-in" };

export interface SessionDeps {
  queryClient: QueryClient;
  /**
   * Navigates to sign-in. `"signed-out"` (the session ended under the person: a 401) adds the
   * notice and `next` = the current page; null (they signed out, here or in another tab) adds
   * neither, so whoever signs in next does not land on the previous person's page.
   */
  toSignIn: (notice: "signed-out" | null, next?: string) => void;
  /**
   * Another tab signed in and `/me` now names a person: re-run the route guards, so a tab
   * sitting on sign-in or sign-up goes on (review L12).
   */
  onSignedInElsewhere?: () => void;
}

let deps: SessionDeps | null = null;
let channel: BroadcastChannel | null = null;
let lastUserId: string | null | undefined;

/**
 * Drops every account response and the dashboard’s own storage keys. `/me` becomes null first:
 * mounted observers keep their last data when entries are merely removed, so the signed-in
 * layout must see "nobody" before anything else goes, and unmounts at once (§10.3).
 */
export function clearAll(queryClient: QueryClient, options: { keepInvite?: boolean } = {}): void {
  void queryClient.cancelQueries();
  queryClient.setQueryData(keys.me, null);
  // Keep public instance discovery. Removing it would start a second request in the sign-in
  // guard that the signed-in shell's last observer cancels when it unmounts.
  queryClient.removeQueries({
    predicate: (q) => q.queryKey[0] !== keys.me[0] && q.queryKey[0] !== keys.instance[0],
  });
  clearPlanHint();
  queryClient.getMutationCache().clear();
  clearStoredNext();
  clearCurrentOrg();
  if (!options.keepInvite) clearPendingInvite();
}

/**
 * Keeps one account's data from ever meeting another's: when `/me` names a different user than
 * the last one, every other entry goes before the new `/me` is rendered.
 */
function watchUser(queryClient: QueryClient): () => void {
  return queryClient.getQueryCache().subscribe((event) => {
    if (event.type !== "updated" || event.query.queryHash !== JSON.stringify(keys.me)) return;
    const me = event.query.state.data as MeResponse | null | undefined;
    if (me === undefined) return;
    const uid = me?.user?.id ?? null;
    if (lastUserId !== undefined && uid !== lastUserId) {
      queryClient.removeQueries({
        predicate: (q) => q.queryKey[0] !== keys.me[0] && q.queryKey[0] !== keys.instance[0],
      });
      if (uid === null) {
        clearStoredNext();
        clearCurrentOrg();
      }
    }
    lastUserId = uid;
  });
}

function broadcast(message: Message): void {
  try {
    channel?.postMessage(message);
  } catch {}
}

/** Wires the 401 handler and the cross-tab channel; returns a cleanup. */
export function initSession(next: SessionDeps): () => void {
  deps = next;
  lastUserId = undefined;
  const unwatch = watchUser(next.queryClient);
  setUnauthenticatedHandler((_failure: ApiFailure) => {
    signedOutHere("signed-out");
  });
  if (typeof BroadcastChannel !== "undefined") {
    channel = new BroadcastChannel("overmark-dashboard");
    channel.onmessage = (event: MessageEvent<Message>) => {
      if (event.data?.type === "signed-out") {
        clearAll(next.queryClient);
        next.toSignIn(null);
      } else if (event.data?.type === "signed-in") {
        void next.queryClient
          .fetchQuery({ ...meQuery, staleTime: 0 })
          .then((me) => {
            if (me?.user) next.onSignedInElsewhere?.();
          })
          .catch(() => {});
      }
    };
  }
  // Back/forward cache: the page may show a session that ended meanwhile.
  const onPageShow = (event: PageTransitionEvent) => {
    if (event.persisted) void next.queryClient.invalidateQueries({ queryKey: keys.me });
  };
  window.addEventListener("pageshow", onPageShow);
  return () => {
    unwatch();
    setUnauthenticatedHandler(null);
    channel?.close();
    channel = null;
    window.removeEventListener("pageshow", onPageShow);
    deps = null;
  };
}

let signingOut = false;

/** This tab learned the session is gone (401): clear, tell the others, go to sign-in. */
function signedOutHere(notice: "signed-out" | null): void {
  if (!deps || signingOut) return;
  signingOut = true;
  const { queryClient, toSignIn } = deps;
  clearAll(queryClient);
  broadcast({ type: "signed-out" });
  toSignIn(notice);
  queueMicrotask(() => {
    signingOut = false;
  });
}

/**
 * The person signs out (user menu, profile). `stay`: the invite page's "Use another account"
 * signs out but keeps the page and the invite token in memory (§5.1). `next`: a page of this
 * dashboard to return to after signing in again.
 */
export async function signOut(options: { stay?: boolean; next?: string } = {}): Promise<void> {
  try {
    await authApi.signOut();
  } catch {
    // Already gone, or offline: clear locally either way.
  }
  if (!deps) return;
  const { queryClient, toSignIn } = deps;
  clearAll(queryClient, { keepInvite: options.stay });
  broadcast({ type: "signed-out" });
  // `next`: "Sign in again" flows (fresh_session_required, §4.2) come back to their page.
  if (!options.stay) toSignIn(null, options.next);
}

/** After a successful sign-in: a clean cache, the new `/me`, and the other tabs told. */
export async function signedIn(queryClient: QueryClient): Promise<MeResponse | null> {
  queryClient.removeQueries({
    predicate: (q) => q.queryKey[0] !== keys.instance[0],
  });
  const me = await queryClient.fetchQuery({ ...meQuery, staleTime: 0 });
  broadcast({ type: "signed-in" });
  return me;
}
