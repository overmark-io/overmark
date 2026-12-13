import type { Person } from "@overmark/shared/types";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { peopleQuery } from "../api/queries/comments";
import { useSignedInMe } from "../api/queries/me";
import { matchesName } from "./people";

// People for a picker (assignee, author filter): the first 20 by name; when that is the whole
// list, filtering is local, else a typed query asks the server (debounced 150 ms).

export function usePeople(
  projectId: string,
  type: "user" | "all",
  q: string,
  enabled: boolean,
): { people: Person[]; loading: boolean } {
  const uid = useSignedInMe().user.id;
  const [debounced, setDebounced] = useState(q);
  useEffect(() => {
    const t = setTimeout(() => setDebounced(q.trim()), 150);
    return () => clearTimeout(t);
  }, [q]);
  const first = useQuery({
    ...peopleQuery(uid, projectId, "", type, 20),
    enabled: enabled && Boolean(uid),
  });
  const complete = (first.data?.length ?? 0) < 20;
  const searched = useQuery({
    ...peopleQuery(uid, projectId, debounced, type, 8),
    enabled: enabled && Boolean(uid) && !complete && debounced !== "",
    placeholderData: keepPreviousData,
  });
  const people =
    complete || q.trim() === ""
      ? (first.data ?? []).filter((p) => matchesName(p, q))
      : (searched.data ?? []);
  return { people, loading: first.isLoading || (searched.isFetching && !complete) };
}
