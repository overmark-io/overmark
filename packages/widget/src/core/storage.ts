// Storage for one project's keys, `overmark:<pk>:<name>` (widget design §4.5). Every access is
// guarded: a sandboxed frame or blocked storage throws, and then the widget keeps its data in
// memory for this page only (the session card says so).

export interface KeyStore {
  get(name: string): string | null;
  set(name: string, value: string): void;
  remove(name: string): void;
  /** False when this area fell back to memory. */
  readonly persistent: boolean;
}

function memory(): KeyStore {
  const m = new Map<string, string>();
  return {
    get: (n) => m.get(n) ?? null,
    set: (n, v) => void m.set(n, v),
    remove: (n) => void m.delete(n),
    persistent: false,
  };
}

/** One area for one project; probes once and falls back to memory when storage throws. */
export function keyStore(area: () => Storage | null | undefined, pk: string): KeyStore {
  const key = (name: string) => `overmark:${pk}:${name}`;
  let s: Storage | null | undefined;
  try {
    s = area();
    const probe = key("probe");
    s?.setItem(probe, "1");
    s?.removeItem(probe);
  } catch {
    s = null;
  }
  if (!s) return memory();
  const store = s;
  const fallback = memory();
  return {
    get(n) {
      try {
        return store.getItem(key(n));
      } catch {
        return fallback.get(n);
      }
    },
    set(n, v) {
      try {
        store.setItem(key(n), v);
      } catch {
        fallback.set(n, v);
      }
    },
    remove(n) {
      try {
        store.removeItem(key(n));
      } catch {
        fallback.remove(n);
      }
    },
    persistent: true,
  };
}

/** JSON of a stored value, or null when missing or unreadable. */
export function readJson<T>(store: KeyStore, name: string): T | null {
  const raw = store.get(name);
  if (raw === null) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}
