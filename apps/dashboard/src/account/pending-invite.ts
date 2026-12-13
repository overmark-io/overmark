// The invite token while the person signs in or signs up (dashboard design §5.1): a module
// variable only. It survives navigation inside this tab, is gone on reload, and never reaches
// the URL, storage, a log or the console.

const TOKEN = /^omi_[A-Za-z0-9_-]{20,200}$/;

interface Pending {
  token: string;
  /** The person chose to sign in or sign up for it: accept as soon as they are signed in. */
  accept: boolean;
  /** The project or organization it leads to, for the "You joined" toast. */
  name?: string;
}

let pending: Pending | null = null;
const listeners = new Set<() => void>();

const notify = () => {
  for (const fn of listeners) fn();
};

/** Reads `#omi_…` from a fragment; null when it is not exactly an invite token. */
export function parseInviteFragment(hash: string): string | null {
  if (!hash.startsWith("#")) return null;
  const token = hash.slice(1);
  return TOKEN.test(token) ? token : null;
}

export function setPendingInvite(token: string, name?: string): void {
  if (pending?.token === token && pending.name === name && !pending.accept) return;
  pending = {
    token,
    accept: false,
    name: name ?? (pending?.token === token ? pending.name : undefined),
  };
  notify();
}

export function pendingInvite(): Pending | null {
  return pending;
}

/** From now on, the signed-in boot path accepts the invite by itself. */
export function acceptPendingWhenSignedIn(): void {
  if (pending) {
    pending = { ...pending, accept: true };
    notify();
  }
}

export function clearPendingInvite(): void {
  if (pending === null) return;
  pending = null;
  notify();
}

export function subscribePendingInvite(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
