import type { Person } from "@overmark/shared/types";
import type { QueryClient } from "@tanstack/react-query";
import { peopleQuery } from "../api/queries/comments";

// Who can be mentioned or assigned (dashboard design §6.4, as the widget's W §7.4): the first
// open asks for 20; fewer back means the list is complete and filtering is local; otherwise each
// query asks the server for 8 (the caller debounces and drops stale answers). Answers are cached
// by the query client for 60 s.

const FIRST = 20;
const QUERY_LIMIT = 8;

export const matchesName = (p: Person, q: string) =>
  p.name.toLowerCase().includes(q.trim().toLowerCase());

export async function searchPeople(
  qc: QueryClient,
  uid: string,
  projectId: string,
  query: string,
  type: "user" | "all" = "all",
): Promise<Person[]> {
  const first = await qc.fetchQuery(peopleQuery(uid, projectId, "", type, FIRST));
  const q = query.trim();
  if (first.length < FIRST || q === "") return first.filter((p) => matchesName(p, q));
  return qc.fetchQuery(peopleQuery(uid, projectId, q, type, QUERY_LIMIT));
}
