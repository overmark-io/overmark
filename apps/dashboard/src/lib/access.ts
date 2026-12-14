import type { QueryClient } from "@tanstack/react-query";
import { isFailure } from "../api/client";
import { keys } from "../api/keys";

// After a refused write (dashboard design §2.7, §4.2): a 403 or 404 means what the person saw
// is out of date, so `me`, the organization and the project are fetched again and controls the
// person lost disappear at the next render.

export function refreshAccessOn(queryClient: QueryClient, error: unknown): void {
  if (!isFailure(error) || (error.status !== 402 && error.status !== 403 && error.status !== 404))
    return;
  void queryClient.invalidateQueries({ queryKey: keys.me });
  void queryClient.invalidateQueries({
    predicate: (q) =>
      q.queryKey[1] === "access" || q.queryKey[1] === "org" || q.queryKey[1] === "project",
  });
}
