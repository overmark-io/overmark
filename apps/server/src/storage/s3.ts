import { createHash, randomBytes } from "node:crypto";
import { AwsV4Signer } from "aws4fetch";
import type { StorageConfig } from "../config";
import { assertKey } from "./keys";
import type { Storage, StorageState, StoredObject } from "./types";
import { StorageError } from "./types";

// The S3-compatible driver (screenshots design §1.4): AWS S3, Cloudflare R2, MinIO. aws4fetch
// only signs; URLs, timeouts, retries and error reduction are ours. URLs, headers and
// signatures never reach a log line or `state.error`: errors keep the operation, the HTTP
// status and the XML `<Code>` only.

export type S3Config = Extract<StorageConfig, { driver: "s3" }>;

export interface S3Timeouts {
  put: number;
  /** Until the response headers; no timer while the body streams. */
  get: number;
  delete: number;
  /** The whole put + get + delete of `check()`. */
  check: number;
}

export const S3_TIMEOUTS: S3Timeouts = { put: 15_000, get: 10_000, delete: 10_000, check: 15_000 };

const EMPTY_SHA256 = createHash("sha256").update("").digest("hex");

export interface S3Options {
  timeouts?: Partial<S3Timeouts>;
  /** Pause before the one retry. */
  retryDelayMs?: number;
}

/** The bucket's base URL, without a trailing slash, by the rules of §1.4. */
export function bucketUrl(config: S3Config): string {
  if (!config.endpoint) {
    return `https://${config.bucket}.s3.${config.region}.amazonaws.com`;
  }
  const endpoint = new URL(config.endpoint);
  if (config.forcePathStyle) return `${endpoint.origin}/${encodeURIComponent(config.bucket)}`;
  return `${endpoint.protocol}//${config.bucket}.${endpoint.host}`;
}

/** The object URL of `key` (each segment encoded; the key alphabet makes that a no-op). */
export function objectUrl(config: S3Config, key: string): string {
  const path = `${config.prefix}${key}`.split("/").map(encodeURIComponent).join("/");
  return `${bucketUrl(config)}/${path}`;
}

/** "<bucket> at <endpoint host>" for the instance status; never credentials. */
export function s3Location(config: S3Config): string {
  const host = config.endpoint
    ? new URL(config.endpoint).host
    : `s3.${config.region}.amazonaws.com`;
  return `${config.bucket} at ${host}`;
}

export interface SignInput {
  method: string;
  url: string;
  headers?: Record<string, string>;
  body?: Uint8Array;
  /** `YYYYMMDDTHHMMSSZ`; default now. */
  datetime?: string;
  /** Sign every header (the AWS documentation's example signs `Range`). */
  allHeaders?: boolean;
}

/**
 * The signed headers of one request. The payload hash is always computed and sent
 * (`x-amz-content-sha256`), never `UNSIGNED-PAYLOAD`.
 */
export async function signS3Request(
  config: Pick<S3Config, "accessKeyId" | "secretAccessKey" | "sessionToken" | "region">,
  input: SignInput,
): Promise<Headers> {
  const body = input.body;
  const headers = new Headers(input.headers);
  if (!headers.has("x-amz-content-sha256")) {
    headers.set(
      "x-amz-content-sha256",
      body && body.length > 0 ? createHash("sha256").update(body).digest("hex") : EMPTY_SHA256,
    );
  }
  const signer = new AwsV4Signer({
    method: input.method,
    url: input.url,
    headers,
    body: body as RequestBody | undefined,
    accessKeyId: config.accessKeyId,
    secretAccessKey: config.secretAccessKey,
    sessionToken: config.sessionToken ?? undefined,
    service: "s3",
    region: config.region,
    datetime: input.datetime,
    allHeaders: input.allHeaders,
  });
  return (await signer.sign()).headers;
}

/** `<Code>` of an S3 XML error body, read up to 4 KiB; null when there is none. */
async function errorCode(res: Response): Promise<string | null> {
  if (!res.body) return null;
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (size < 4096) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      size += value.length;
    }
  } catch {
    return null;
  } finally {
    reader.cancel().catch(() => {});
  }
  const text = Buffer.concat(chunks).subarray(0, 4096).toString("utf8");
  const code = /<Code>([A-Za-z0-9.]{1,64})<\/Code>/.exec(text)?.[1];
  return code ?? null;
}

/** A network failure's safe code (ECONNREFUSED, ENOTFOUND, …). */
function networkReason(error: unknown): string {
  for (let e: unknown = error, depth = 0; e && depth < 4; depth++) {
    const code = (e as { code?: unknown }).code;
    if (typeof code === "string" && /^[A-Z_]{2,40}$/.test(code)) return code;
    e = (e as { cause?: unknown }).cause;
  }
  return "network error";
}

class Retryable extends StorageError {}

type RequestBody = NonNullable<RequestInit["body"]>;

export function createS3Storage(config: S3Config, options: S3Options = {}): Storage {
  const timeouts = { ...S3_TIMEOUTS, ...options.timeouts };
  const retryDelayMs = options.retryDelayMs ?? 200;
  const location = s3Location(config);
  let last: StorageState = {
    driver: "s3",
    state: "error",
    location,
    checkedAt: null,
    error: "not checked yet",
  };

  /**
   * One signed request. Resolves to the response once its headers arrived (the timer stops
   * there); a network error, timeout or 5xx is a `StorageError` (5xx and network: `Retryable`).
   */
  async function send(
    op: "PUT" | "GET" | "DELETE",
    key: string,
    timeoutMs: number,
    body?: Uint8Array,
    contentType?: string,
  ): Promise<Response> {
    assertKey(key);
    const url = objectUrl(config, key);
    const extra: Record<string, string> = {};
    if (body) {
      extra["content-type"] = contentType ?? "application/octet-stream";
      extra["content-length"] = String(body.length);
    }
    const headers = await signS3Request(config, { method: op, url, headers: extra, body });
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, {
        method: op,
        headers,
        body: body as RequestBody | undefined,
        signal: controller.signal,
        redirect: "manual",
      });
      if (res.status >= 500) {
        const code = await errorCode(res);
        throw new Retryable(`s3 ${op} ${res.status}${code ? ` ${code}` : ""}`);
      }
      return res;
    } catch (error) {
      if (error instanceof StorageError) throw error;
      if (controller.signal.aborted) throw new StorageError(`s3 ${op} timed out`);
      throw new Retryable(`s3 ${op} ${networkReason(error)}`, { cause: error });
    } finally {
      clearTimeout(timer);
    }
  }

  /** `send` with one retry on network errors and 5xx. */
  async function withRetry(run: () => Promise<Response>): Promise<Response> {
    try {
      return await run();
    } catch (error) {
      if (!(error instanceof Retryable)) throw error;
      await new Promise((r) => setTimeout(r, retryDelayMs));
      return run();
    }
  }

  async function refused(op: string, res: Response): Promise<never> {
    const code = await errorCode(res);
    throw new StorageError(`s3 ${op} ${res.status}${code ? ` ${code}` : ""}`);
  }

  const storage: Storage = {
    driver: "s3",
    async put(key, body, contentType) {
      const res = await withRetry(() => send("PUT", key, timeouts.put, body, contentType));
      if (res.status !== 200 && res.status !== 204) await refused("PUT", res);
      await res.body?.cancel().catch(() => {});
    },
    async get(key): Promise<StoredObject | null> {
      const res = await withRetry(() => send("GET", key, timeouts.get));
      if (res.status === 404) {
        await res.body?.cancel().catch(() => {});
        return null;
      }
      if (res.status !== 200 || !res.body) await refused("GET", res);
      const size = Number(res.headers.get("content-length"));
      return {
        body: res.body as ReadableStream<Uint8Array>,
        size: Number.isFinite(size) ? size : 0,
      };
    },
    async delete(key) {
      const res = await withRetry(() => send("DELETE", key, timeouts.delete));
      if (res.status !== 204 && res.status !== 200 && res.status !== 404) {
        await refused("DELETE", res);
      }
      await res.body?.cancel().catch(() => {});
    },
    async check() {
      const key = `.overmark-probe/${randomBytes(16).toString("hex")}`;
      const probe = new Uint8Array(randomBytes(16));
      let error: string | null = null;
      const run = async () => {
        try {
          await storage.put(key, probe, "application/octet-stream");
          const got = await storage.get(key);
          if (!got) throw new StorageError("s3 check: the probe object was not found after PUT");
          const back = new Uint8Array(await new Response(got.body).arrayBuffer());
          if (!Buffer.from(back).equals(Buffer.from(probe))) {
            throw new StorageError("s3 check read back different bytes");
          }
        } catch (e) {
          // Also when PUT worked and GET did not: no probe object left per check (review R18).
          await storage.delete(key).catch(() => {});
          throw e;
        }
        // A bucket that refuses deletes fails the check, as before.
        await storage.delete(key);
      };
      let timer: NodeJS.Timeout | undefined;
      try {
        await Promise.race([
          run(),
          new Promise<never>((_, reject) => {
            timer = setTimeout(
              () => reject(new StorageError("s3 check timed out")),
              timeouts.check,
            );
          }),
        ]);
      } catch (e) {
        error = e instanceof StorageError ? e.message : "s3 check failed";
      } finally {
        clearTimeout(timer);
      }
      last = {
        driver: "s3",
        state: error ? "error" : "ok",
        location,
        checkedAt: new Date().toISOString(),
        error,
      };
      return last;
    },
    state: () => last,
  };
  return storage;
}
