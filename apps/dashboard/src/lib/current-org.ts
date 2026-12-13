// The last organization used (dashboard design §3.3): an id, not a secret, and only used when
// it is still in `me.organizations`.

const KEY = "overmark:dashboard:org";

export function readCurrentOrg(): string | null {
  try {
    const value = localStorage.getItem(KEY);
    return value && /^[A-Za-z0-9_-]{1,64}$/.test(value) ? value : null;
  } catch {
    return null;
  }
}

export function writeCurrentOrg(id: string): void {
  try {
    localStorage.setItem(KEY, id);
  } catch {}
}

export function clearCurrentOrg(): void {
  try {
    localStorage.removeItem(KEY);
  } catch {}
}
