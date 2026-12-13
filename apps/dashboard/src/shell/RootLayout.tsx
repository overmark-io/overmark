import { useQueryClient } from "@tanstack/react-query";
import { Outlet, useRouter } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { Toaster } from "#components/toast";
import { isSafeNext } from "../lib/next";
import { setTitle } from "../lib/title";
import { initSession } from "../session";
import { InviteAutoAccept } from "./InviteAutoAccept";

// The root of every screen: session wiring, toasts, and the route-change announcer
// (dashboard design §9.12): on a move to another screen, focus goes to the new screen's h1 and
// its title is read out. Routes that are one screen (a list and its thread, `staticData.screen`)
// keep focus where the screen put it: on the row after j/k, in the search box after "/", in the
// thread pane after Enter (review H2).

declare module "@tanstack/react-router" {
  interface StaticDataRouteOption {
    /** Routes with the same value (and the same project) are one screen to the announcer. */
    screen?: string;
  }
}

type Leaf = { pathname: string; staticData?: { screen?: string }; params?: unknown };

/** Which screen a resolved location shows: list and thread routes of one screen share a key. */
export function screenKey(leaf: Leaf | undefined, pathname: string): string {
  const screen = leaf?.staticData?.screen;
  if (!screen) return `path:${pathname}`;
  const params = (leaf?.params ?? {}) as Record<string, string | undefined>;
  return `screen:${screen}:${params.projectId ?? ""}`;
}

function RouteAnnouncer() {
  const router = useRouter();
  const [message, setMessage] = useState("");
  const first = useRef(true);
  const lastScreen = useRef<string | null>(null);
  useEffect(
    () =>
      router.subscribe("onResolved", ({ pathChanged, toLocation }) => {
        if (!pathChanged) return;
        const key = screenKey(router.state.matches.at(-1), toLocation.pathname);
        const sameScreen = key === lastScreen.current;
        lastScreen.current = key;
        requestAnimationFrame(() => {
          const h1 = document.querySelector<HTMLElement>("#content h1, main h1");
          const title = h1?.textContent?.trim() ?? "";
          setTitle(title);
          // The first screen keeps the browser's own focus; later ones move it to the title.
          if (first.current) {
            first.current = false;
            return;
          }
          if (sameScreen) return;
          if (h1) {
            if (!h1.hasAttribute("tabindex")) h1.setAttribute("tabindex", "-1");
            h1.focus({ preventScroll: true });
          }
          setMessage(title);
        });
      }),
    [router],
  );
  return (
    <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">
      {message}
    </div>
  );
}

export function RootLayout() {
  const router = useRouter();
  const queryClient = useQueryClient();
  useEffect(
    () =>
      initSession({
        queryClient,
        toSignIn: (notice, next) => {
          const { pathname, searchStr, hash } = router.state.location;
          const here = `${pathname}${searchStr}${hash ? `#${hash}` : ""}`;
          const leaving =
            next && isSafeNext(next)
              ? next
              : notice && !pathname.startsWith("/sign-") && pathname !== "/"
                ? here
                : undefined;
          void router.navigate({
            to: "/sign-in",
            search: { ...(leaving ? { next: leaving } : {}), ...(notice ? { notice } : {}) },
            replace: true,
          });
        },
        onSignedInElsewhere: () => {
          // The signed-out-only screens' guards send a signed-in person on (to `next` or `/`).
          if (/^\/sign-(in|up)$/.test(router.state.location.pathname)) void router.invalidate();
        },
      }),
    [queryClient, router],
  );
  return (
    <Toaster>
      <a
        href="#content"
        className="fixed top-2 left-2 z-(--z-skip) inline-flex h-10 items-center rounded-lg bg-background px-4 text-control text-foreground shadow-2 outline-hidden not-focus-visible:sr-only focus-visible:ring-2 focus-visible:ring-ring"
      >
        Skip to content
      </a>
      <Outlet />
      <InviteAutoAccept />
      <RouteAnnouncer />
    </Toaster>
  );
}
