import type { Person } from "@overmark/shared";
import type { ApiClient } from "../api/client";

// Who can be mentioned or assigned (widget design §7.4): the first open asks for 20; fewer back
// means the list is complete and filtering is local; otherwise each query asks the server,
// debounced by the caller, earlier request aborted, answers cached per query for 60 s.

const FIRST = 20;
const QUERY_LIMIT = 8;
const TTL = 60_000;

export interface People {
  /** People matching `query` (case-insensitive substring of the name). */
  search(query: string): Promise<Person[]>;
  /** Users who can be assigned (the first 20 by name; §7.2). */
  users(): Promise<Person[]>;
  clear(): void;
}

export const matches = (p: Person, q: string) =>
  p.name.toLowerCase().includes(q.trim().toLowerCase());

export function createPeople(api: ApiClient, now: () => number = Date.now): People {
  let first: { at: number; people: Person[]; complete: boolean } | null = null;
  let firstLoad: Promise<void> | null = null;
  const byQuery = new Map<string, { at: number; people: Person[] }>();
  let inflight: AbortController | null = null;

  const loadFirst = async () => {
    if (first && now() - first.at < TTL) return;
    firstLoad ??= api
      .request<{ people: Person[] }>("GET", "/people", { query: { limit: FIRST } })
      .then((r) => {
        first = { at: now(), people: r.people, complete: r.people.length < FIRST };
      })
      .finally(() => {
        firstLoad = null;
      });
    await firstLoad;
  };

  return {
    async search(query) {
      await loadFirst();
      const f = first as { people: Person[]; complete: boolean } | null;
      if (!f) return [];
      const q = query.trim();
      if (f.complete || q === "") return f.people.filter((p) => matches(p, q));
      const key = q.toLowerCase();
      const hit = byQuery.get(key);
      if (hit && now() - hit.at < TTL) return hit.people;
      inflight?.abort();
      const ctrl = new AbortController();
      inflight = ctrl;
      try {
        const r = await api.request<{ people: Person[] }>("GET", "/people", {
          query: { q, limit: QUERY_LIMIT },
          signal: ctrl.signal,
        });
        byQuery.set(key, { at: now(), people: r.people });
        return r.people;
      } finally {
        if (inflight === ctrl) inflight = null;
      }
    },
    async users() {
      const r = await api.request<{ people: Person[] }>("GET", "/people", {
        query: { type: "user", limit: FIRST },
      });
      return r.people;
    },
    clear() {
      first = null;
      byQuery.clear();
    },
  };
}
