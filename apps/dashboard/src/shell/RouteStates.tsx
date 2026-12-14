import { useRouter } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { Button } from "#components/button";
import { Mark, Wordmark } from "#components/mark";
import { NotFound, Skeleton } from "#components/states";
import { useMe } from "../api/queries/me";
import { SignedInLayout } from "./SignedInLayout";

// The not-found screen and the root error boundary (dashboard design §2.8). Signed in, an
// unknown route renders inside the shell's frame look (N1); signed out, with the mark above.
// The boundary shows the error's name only; `console.error` keeps the details for a developer.

export function NotFoundScreen() {
  const signedIn = Boolean(useMe().data?.user);
  if (signedIn) {
    return (
      <SignedInLayout>
        <NotFound />
      </SignedInLayout>
    );
  }
  return (
    <div className="flex min-h-dvh items-center justify-center bg-canvas px-4">
      <main id="content" tabIndex={-1} className="flex flex-col items-center gap-2">
        <Mark size={28} />
        <NotFound />
      </main>
    </div>
  );
}

export function RouteError({ error }: { error: unknown }) {
  const router = useRouter();
  // The error boundary is the one place that logs (dashboard design §2.8, §10.2).
  console.error(error);
  const name = error instanceof Error ? error.name : "Error";
  return (
    <div className="flex min-h-dvh items-center justify-center bg-canvas px-4">
      <div className="flex max-w-[400px] flex-col items-center gap-3 text-center" role="alert">
        <Mark size={28} />
        <h1 className="text-heading">Something broke on this screen.</h1>
        <p className="font-mono text-code text-muted-foreground">{name}</p>
        <Button onClick={() => router.invalidate().then(() => location.reload())}>Reload</Button>
      </div>
    </div>
  );
}

/**
 * The root route's pending screen (review L3): while `/instance` and `/me` load on a cold start,
 * nothing for 400 ms (§2.8, no flash on fast loads), then the shell's outline with skeletons.
 */
export function BootPending() {
  const [show, setShow] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setShow(true), 400);
    return () => clearTimeout(t);
  }, []);
  if (!show) return null;
  return (
    <div className="flex min-h-dvh bg-canvas" aria-busy="true">
      <span className="sr-only">Loading</span>
      <div className="hidden w-[256px] flex-none flex-col gap-3 p-3 lg:flex">
        <Wordmark className="h-7" />
        <Skeleton className="h-[30px] w-full" />
        <Skeleton className="h-4 w-1/3" />
        <Skeleton className="h-[30px] w-full" />
        <Skeleton className="h-[30px] w-full" />
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-3 bg-background p-4 sm:p-6 lg:my-2 lg:mr-2 lg:rounded-xl lg:p-8 lg:shadow-1">
        <Wordmark className="h-6 lg:hidden" />
        <Skeleton className="hidden h-6 w-48 lg:block" />
        <Skeleton className="h-14 w-full" />
        <Skeleton className="h-14 w-full" />
        <Skeleton className="h-14 w-5/6" />
      </div>
    </div>
  );
}
