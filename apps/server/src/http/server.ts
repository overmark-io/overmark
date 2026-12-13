import { type ServerType, serve } from "@hono/node-server";

/**
 * Node's HTTP timeouts (review N2). Node's default lets a request take 300 s to arrive, so a
 * client could send the headers of a write, wait for a removal, and send the body afterwards.
 * JSON bodies are at most 64 kB (`MAX_BODY_BYTES`); screenshot uploads at most 2 MiB, and the
 * widget gives an upload the same 15 s (review R21): a 2 MiB image needs about 1.2 Mbit/s, a
 * typical viewport WebP of 100–300 kB far less. A slower upload fails and the comment is sent
 * without the screenshot. The check runs every second instead of Node's default 30 s, so the
 * limit holds to about a second.
 */
export const SERVER_TIMEOUTS = {
  /** Headers must be complete this long after the connection is accepted. */
  headersTimeoutMs: 10_000,
  /** The whole request, body included, must have arrived within this time. */
  requestTimeoutMs: 15_000,
  /** How often Node checks the two above. */
  connectionsCheckingIntervalMs: 1_000,
} as const;

export function startServer(
  fetch: (request: Request) => Response | Promise<Response>,
  port: number,
  onListen: (info: { port: number }) => void,
  timeouts: Partial<Record<keyof typeof SERVER_TIMEOUTS, number>> = {},
): ServerType {
  const t = { ...SERVER_TIMEOUTS, ...timeouts };
  return serve(
    {
      fetch,
      port,
      serverOptions: {
        headersTimeout: t.headersTimeoutMs,
        requestTimeout: t.requestTimeoutMs,
        connectionsCheckingInterval: t.connectionsCheckingIntervalMs,
      },
    },
    onListen,
  );
}
