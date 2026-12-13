import { useEffect, useRef, useState } from "preact/hooks";

// One small store (widget design §3.1). State is replaced, never mutated; domain modules are
// plain functions over the store and the API client, components only render and call them.

export type Listener<S> = (state: S, previous: S) => void;
export type Patch<S> = Partial<S> | ((state: S) => Partial<S>);

export interface Store<S> {
  get(): S;
  set(patch: Patch<S>): void;
  subscribe(fn: Listener<S>): () => void;
}

export function createStore<S extends object>(initial: S): Store<S> {
  let state = initial;
  const listeners = new Set<Listener<S>>();
  return {
    get: () => state,
    set(patch) {
      const next = typeof patch === "function" ? patch(state) : patch;
      const previous = state;
      state = { ...state, ...next };
      for (const fn of [...listeners]) fn(state, previous);
    },
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
}

/** A Preact hook: the selected value, re-rendering only when `equal` says it changed. */
export function useStore<S, T>(
  store: Store<S>,
  selector: (state: S) => T,
  equal: (a: T, b: T) => boolean = Object.is,
): T {
  const [value, setValue] = useState(() => selector(store.get()));
  const latest = useRef({ selector, equal, value });
  latest.current = { selector, equal, value };
  useEffect(() => {
    const check = () => {
      const { selector: sel, equal: eq, value: current } = latest.current;
      const next = sel(store.get());
      if (!eq(current, next)) setValue(() => next);
    };
    check();
    return store.subscribe(check);
  }, [store]);
  return value;
}
