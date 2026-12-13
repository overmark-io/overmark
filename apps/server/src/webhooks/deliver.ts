import { Agent as HttpAgent, request as httpRequest, type IncomingMessage } from "node:http";
import { Agent as HttpsAgent, request as httpsRequest } from "node:https";
import { WEBHOOK_LIMITS } from "@overmark/shared/limits";
import {
  type Allowlist,
  type CheckedUrl,
  checkUrl,
  compileAllowlist,
  type Resolver,
  safeLookup,
  systemResolver,
  type WebhookPolicy,
  WebhookUrlError,
} from "./ssrf";

// One webhook POST (MCP and webhooks design §3.5): our own Agents whose `lookup` is the SSRF
// check, a connect timeout and a total timeout, redirects never followed, at most 1 024 bytes of
// the response read. Never throws: every outcome is a `SendResult`.

export interface SendRequest {
  url: string;
  body: string;
  headers: Record<string, string>;
}

export interface SendResult {
  /** 2xx. */
  ok: boolean;
  status: number | null;
  ms: number;
  /** First bytes of the response body, cleaned for display. */
  excerpt: string | null;
  /** Short, single line; null on success. */
  error: string | null;
  /** Seconds from `Retry-After` (429/503 only). */
  retryAfter: number | null;
}

export type Send = (req: SendRequest) => Promise<SendResult>;

export interface SenderOptions {
  policy: WebhookPolicy;
  resolve?: Resolver;
  connectTimeoutMs?: number;
  totalTimeoutMs?: number;
}

export interface Sender {
  send: Send;
  /** Closes pooled sockets. */
  close(): void;
}

/** UTF-8 with replacement characters, control characters other than line breaks and tabs removed. */
export function cleanExcerpt(bytes: Buffer): string {
  return new TextDecoder("utf-8", { fatal: false }).decode(bytes).replace(/[^\P{Cc}\n\t]/gu, "");
}

/** `Retry-After` as seconds: a number or an HTTP date; null when absent or unreadable. */
export function parseRetryAfter(value: string | undefined, now = Date.now()): number | null {
  if (!value) return null;
  const v = value.trim();
  if (/^\d+$/.test(v)) return Number(v);
  const at = Date.parse(v);
  if (Number.isNaN(at)) return null;
  return Math.max(0, Math.ceil((at - now) / 1000));
}

function describe(error: unknown): string {
  const e = error as { code?: string; message?: string };
  if (e?.code === "EADDRREFUSED") return "address refused (private network)";
  if (e?.code === "ENOTFOUND") return "ENOTFOUND: host not found";
  const text = [e?.code, e?.message].filter(Boolean).join(": ") || String(error);
  return text.replace(/\s+/g, " ").slice(0, 500);
}

export function createSender(options: SenderOptions): Sender {
  const resolve = options.resolve ?? systemResolver;
  const connectMs = options.connectTimeoutMs ?? WEBHOOK_LIMITS.connectTimeoutMs;
  const totalMs = options.totalTimeoutMs ?? WEBHOOK_LIMITS.totalTimeoutMs;
  const allow: Allowlist = compileAllowlist(options.policy);
  // A pooled socket was checked when it connected; the address it is connected to is fixed.
  const agentOptions = { keepAlive: true, maxSockets: WEBHOOK_LIMITS.batch };
  const http = new HttpAgent(agentOptions);
  const https = new HttpsAgent(agentOptions);

  const send: Send = (req) => {
    const start = performance.now();
    const elapsed = () => Math.round(performance.now() - start);
    const fail = (error: string, status: number | null = null): SendResult => ({
      ok: false,
      status,
      ms: elapsed(),
      excerpt: null,
      error,
      retryAfter: null,
    });
    let checked: CheckedUrl;
    try {
      checked = checkUrl(req.url, options.policy, allow);
    } catch (error) {
      if (error instanceof WebhookUrlError) {
        return Promise.resolve(
          fail(
            error.reason === "private" || error.reason === "local_name"
              ? "address refused (private network)"
              : `url refused: ${error.message}`,
          ),
        );
      }
      return Promise.resolve(fail(describe(error)));
    }
    // Per request, so the rules of this URL are the ones its connection is checked against.
    const lookup = safeLookup(() => checked, allow, resolve);

    return new Promise<SendResult>((done) => {
      let finished = false;
      const finish = (result: SendResult) => {
        if (finished) return;
        finished = true;
        clearTimeout(total);
        clearTimeout(connect);
        done(result);
      };
      const isHttps = checked.url.protocol === "https:";
      const body = Buffer.from(req.body, "utf8");
      const r = (isHttps ? httpsRequest : httpRequest)(checked.url, {
        method: "POST",
        agent: isHttps ? https : http,
        lookup: lookup as unknown as NonNullable<Parameters<typeof httpRequest>[1]>["lookup"],
        headers: { ...req.headers, "content-length": String(body.length) },
      });
      let connect: NodeJS.Timeout | undefined;
      const total = setTimeout(() => {
        finish(fail("timeout"));
        r.destroy();
      }, totalMs);
      r.on("socket", (socket) => {
        if (!socket.connecting) return;
        connect = setTimeout(() => {
          finish(fail("connect timeout"));
          r.destroy();
        }, connectMs);
        socket.once("connect", () => clearTimeout(connect));
      });
      r.on("error", (error) => finish(fail(describe(error))));
      r.on("response", (res: IncomingMessage) => {
        const status = res.statusCode ?? 0;
        const chunks: Buffer[] = [];
        let size = 0;
        const max = WEBHOOK_LIMITS.responseExcerptBytes;
        const complete = () => {
          const excerpt = size > 0 ? cleanExcerpt(Buffer.concat(chunks).subarray(0, max)) : null;
          const ok = status >= 200 && status < 300;
          const retryAfter =
            status === 429 || status === 503
              ? parseRetryAfter(res.headers["retry-after"] as string | undefined)
              : null;
          let error: string | null = null;
          if (status >= 300 && status < 400) error = `redirect ${status} not followed`;
          else if (!ok) error = `HTTP ${status}`;
          finish({ ok, status, ms: elapsed(), excerpt, error, retryAfter });
        };
        res.on("data", (chunk: Buffer) => {
          if (size < max) chunks.push(chunk);
          size += chunk.length;
          if (size >= max) {
            complete();
            res.destroy();
          }
        });
        res.on("end", complete);
        res.on("error", complete);
        res.on("close", complete);
      });
      r.end(body);
    });
  };

  return {
    send,
    close() {
      http.destroy();
      https.destroy();
    },
  };
}
