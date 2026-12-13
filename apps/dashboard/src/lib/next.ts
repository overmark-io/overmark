// Where to go after signing in (dashboard design §3.2). Only a same-origin path that cannot
// loop back into sign-in or reach a server route; everything else is "/".

const MAX = 512;
const CONTROL = /\p{Cc}/u;
const BLOCKED = ["/api/", "/w/", "/w.js", "/widget/", "/invite", "/sign-"];

export function isSafeNext(value: unknown, origin: string = location.origin): value is string {
  if (typeof value !== "string" || value.length === 0 || value.length > MAX) return false;
  if (value[0] !== "/" || value[1] === "/" || value[1] === "\\") return false;
  if (CONTROL.test(value)) return false;
  let decoded: string;
  try {
    decoded = decodeURIComponent(value);
  } catch {
    return false;
  }
  if (CONTROL.test(decoded)) return false;
  let url: URL;
  try {
    url = new URL(value, origin);
  } catch {
    return false;
  }
  if (url.origin !== origin) return false;
  // Dot segments can resolve to `//host` (protocol-relative) or `/\host`: refuse what the parsed
  // path would mean to a browser, not only what was typed.
  if (url.pathname.startsWith("//") || url.pathname.startsWith("/\\")) return false;
  const path = url.pathname.toLowerCase();
  return !BLOCKED.some((b) => path === b.replace(/\/$/, "") || path.startsWith(b));
}

/** The safe path (path, search and hash of the parsed URL), else "/". */
export function safeNext(value: unknown, origin: string = location.origin): string {
  if (!isSafeNext(value, origin)) return "/";
  const url = new URL(value, origin);
  return `${url.pathname}${url.search}${url.hash}`;
}

const STORE_KEY = "overmark:dashboard:next";
const STORE_MAX_AGE_MS = 30 * 60 * 1000;

/** For flows that leave the dashboard (magic link, email confirmation). */
export function storeNext(path: string): void {
  if (!isSafeNext(path) || path === "/") return;
  try {
    sessionStorage.setItem(STORE_KEY, JSON.stringify({ path, at: Date.now() }));
  } catch {}
}

/** Read once on the next signed-in boot; removed on read. */
export function takeStoredNext(): string | null {
  let raw: string | null = null;
  try {
    raw = sessionStorage.getItem(STORE_KEY);
    sessionStorage.removeItem(STORE_KEY);
  } catch {
    return null;
  }
  if (!raw) return null;
  try {
    const { path, at } = JSON.parse(raw) as { path?: unknown; at?: unknown };
    if (typeof at !== "number" || Date.now() - at > STORE_MAX_AGE_MS || at > Date.now())
      return null;
    return isSafeNext(path) ? safeNext(path) : null;
  } catch {
    return null;
  }
}

export function clearStoredNext(): void {
  try {
    sessionStorage.removeItem(STORE_KEY);
  } catch {}
}
