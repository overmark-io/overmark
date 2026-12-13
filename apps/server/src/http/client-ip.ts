import { getConnInfo } from "@hono/node-server/conninfo";
import type { Context } from "hono";

/**
 * The client's address. With `hops` = n ≥ 1 trusted proxies in front of us, it is the n-th
 * entry from the right of X-Forwarded-For (the one our outermost proxy added); with 0, or when
 * the header is shorter, the socket address. Entries further left are client-controlled.
 */
export function clientIp(c: Context, hops: number): string | null {
  if (hops > 0) {
    const entries = (c.req.header("x-forwarded-for") ?? "")
      .split(",")
      .map((entry) => entry.trim())
      .filter(Boolean);
    const entry = entries[entries.length - hops];
    if (entry) return entry;
  }
  return socketAddress(c);
}

function socketAddress(c: Context): string | null {
  try {
    return getConnInfo(c).remote.address ?? null;
  } catch {
    // app.request() in tests has no socket.
    return null;
  }
}
