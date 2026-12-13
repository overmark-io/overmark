import { createServer, type Server } from "node:http";

// A recording webhook receiver for the demo (MCP and webhooks design §4.2 "Demo additions"):
// `/hook` answers 200, `/fail` 500, `/gone` 410. Every request is kept (method, path, headers,
// body as text) and read back at `<host>/__demo/webhooks.json`. DELETE there clears it.
//
// Port: DEMO_WEBHOOK_PORT (default 3202), on 127.0.0.1 only. The instance is told to allow it
// with WEBHOOK_ALLOWED_HOSTS=127.0.0.1/32 (private addresses are refused otherwise).

export interface ReceivedWebhook {
  at: number;
  path: string;
  headers: Record<string, string>;
  body: string;
}

const MAX_KEPT = 500;
const MAX_BODY = 256 * 1024;

export function startWebhookReceiver(port: number): Promise<{
  server: Server;
  received: () => ReceivedWebhook[];
  clear: () => void;
}> {
  let received: ReceivedWebhook[] = [];
  const server = createServer((req, res) => {
    const path = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size <= MAX_BODY) chunks.push(c);
    });
    req.on("end", () => {
      const headers: Record<string, string> = {};
      for (const [k, v] of Object.entries(req.headers)) {
        if (typeof v === "string") headers[k] = v;
      }
      received.push({
        at: Date.now(),
        path,
        headers,
        body: Buffer.concat(chunks).toString("utf8"),
      });
      if (received.length > MAX_KEPT) received = received.slice(-MAX_KEPT);
      const status = path === "/hook" ? 200 : path === "/fail" ? 500 : path === "/gone" ? 410 : 404;
      res.writeHead(status, { "content-type": "text/plain" });
      res.end(status === 200 ? "ok" : status === 500 ? "the demo receiver fails on purpose" : "");
    });
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () =>
      resolve({
        server,
        received: () => received,
        clear: () => {
          received = [];
        },
      }),
    );
  });
}
