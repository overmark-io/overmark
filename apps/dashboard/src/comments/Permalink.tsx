import { useQuery } from "@tanstack/react-query";
import { useNavigate, useParams } from "@tanstack/react-router";
import { useEffect } from "react";
import { ErrorBlock, NotFound, Skeleton } from "#components/states";
import { isFailure } from "../api/client";
import { threadQuery } from "../api/queries/comments";
import { useSignedInMe } from "../api/queries/me";

// `/c/:commentId` (dashboard design §3.1): loads the thread, then replaces itself with the
// thread in its project's list. A thread the person cannot see is the not-found screen.

export function Permalink() {
  const { commentId } = useParams({ from: "/app/c/$commentId" });
  const uid = useSignedInMe().user.id;
  const navigate = useNavigate();
  const thread = useQuery(threadQuery(uid, commentId));
  const projectId = thread.data?.comment.projectId;
  useEffect(() => {
    if (projectId) {
      void navigate({
        to: "/p/$projectId/comments/$commentId",
        params: { projectId, commentId },
        search: { status: "open,in_progress,resolved" },
        replace: true,
      });
    }
  }, [projectId, commentId, navigate]);
  if (thread.isError) {
    if (isFailure(thread.error) && (thread.error.status === 404 || thread.error.status === 403)) {
      return <NotFound />;
    }
    return (
      <ErrorBlock
        onRetry={() => void thread.refetch()}
        error={thread.error}
        retrying={thread.isFetching}
      />
    );
  }
  return (
    // The thread's outline while it loads (§4.2 `/c/$commentId`): toolbar, page line, message.
    <div className="flex flex-col" aria-busy="true">
      <span className="sr-only">Loading</span>
      <div className="flex min-h-12 items-center gap-2 border-b border-border px-4 sm:px-6">
        <Skeleton className="h-8 w-20" />
        <Skeleton className="h-8 w-24" />
      </div>
      <div className="flex flex-col gap-5 px-4 pt-5 sm:px-6">
        <Skeleton className="my-0.5 h-3 w-1/2 max-w-[320px]" />
        <Skeleton className="h-3.5 w-full max-w-[560px]" />
        <Skeleton className="h-3.5 w-2/3 max-w-[420px]" />
      </div>
    </div>
  );
}
