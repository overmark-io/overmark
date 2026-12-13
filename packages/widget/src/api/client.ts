import { encodeJson } from "../core/json";
import { ApiFailure } from "./errors";

// The widget API client (widget design §4.8): `fetch` to `<base>/api/v1/w/<pk><path>`, CORS, no
// credentials, no referrer, a bearer when a session exists. 15 s timeout (code `timeout`, not
// `network`). 503 `busy` is retried once after `retryAfter`, except for a new comment or reply.

export interface RequestOptions {
  body?: unknown;
  query?: Record<string, string | number | boolean | undefined>;
  signal?: AbortSignal;
  /** Never retry (posting a comment or a reply). */
  noRetry?: boolean;
  /** Send without the bearer even when a session exists. */
  anonymous?: boolean;
  /** A raw body (an upload), sent with its own type as `Content-Type`. */
  bytes?: Blob;
  /** Resolve a successful answer as a `Blob` (an image). */
  blob?: true;
  timeoutMs?: number;
}

export interface ApiClient {
  request<T>(method: string, path: string, options?: RequestOptions): Promise<T>;
  /** Public invite lookup, outside the widget path (`/api/v1/invites/lookup`). */
  lookupInvite<T>(token: string): Promise<T>;
  setToken(token: string | null): void;
}

export interface ClientDeps {
  base: string;
  pk: string;
  fetch: typeof fetch;
  setTimeout: typeof setTimeout;
  clearTimeout: typeof clearTimeout;
  timeoutMs?: number;
}

const BUSY_RETRY_MAX_S = 10;

export function createClient(deps: ClientDeps): ApiClient {
  let token: string | null = null;
  const timeoutMs = deps.timeoutMs ?? 15_000;

  async function send<T>(
    method: string,
    url: string,
    options: RequestOptions,
    attempt: number,
  ): Promise<T> {
    const headers: Record<string, string> = {};
    if (token && !options.anonymous) headers.Authorization = `Bearer ${token}`;
    const { bytes } = options;
    const hasBody = options.body !== undefined;
    if (hasBody || bytes) headers["Content-Type"] = bytes?.type || "application/json";
    const controller = new AbortController();
    const onAbort = () => controller.abort();
    options.signal?.addEventListener("abort", onAbort);
    let timedOut = false;
    const timer = deps.setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, options.timeoutMs ?? timeoutMs);
    let res: Response;
    try {
      res = await deps.fetch(url, {
        method,
        mode: "cors",
        credentials: "omit",
        cache: url.endsWith("/config") ? "default" : "no-store",
        referrerPolicy: "no-referrer",
        headers,
        body: bytes ?? (hasBody ? encodeJson(options.body) : undefined),
        signal: controller.signal,
      });
    } catch {
      if (options.signal?.aborted) throw new ApiFailure(0, "aborted", "aborted");
      // No answer in time is not a refusal: the instance may be up but slow (M5).
      if (timedOut) throw new ApiFailure(0, "timeout", "timed out");
      throw new ApiFailure(0, "network", "network error");
    } finally {
      deps.clearTimeout(timer);
      options.signal?.removeEventListener("abort", onAbort);
    }
    if (res.status === 204) return undefined as T;
    if (options.blob && res.ok) {
      try {
        return (await res.blob()) as T;
      } catch {
        throw new ApiFailure(0, "network", "network error");
      }
    }
    let json: unknown = null;
    try {
      json = await res.json();
    } catch {}
    // A success whose body never fully arrived (aborted, cut off) is a network failure, not null.
    if (res.ok) {
      if (json === null) throw new ApiFailure(0, "network", "network error");
      return json as T;
    }
    const error = (json as { error?: { code?: unknown; message?: unknown; details?: unknown } })
      ?.error;
    const details =
      error?.details && typeof error.details === "object"
        ? (error.details as Record<string, unknown>)
        : null;
    const retryAfter = typeof details?.retryAfter === "number" ? details.retryAfter : null;
    const code =
      typeof error?.code === "string" ? error.code : res.status >= 500 ? "internal" : "unknown";
    if (code === "busy" && attempt === 0 && !options.noRetry) {
      const wait = Math.min(retryAfter ?? 1, BUSY_RETRY_MAX_S) * 1000;
      await new Promise((r) => deps.setTimeout(r, wait));
      return send<T>(method, url, options, 1);
    }
    throw new ApiFailure(
      res.status,
      code,
      typeof error?.message === "string" ? error.message : `HTTP ${res.status}`,
      details,
      retryAfter,
    );
  }

  return {
    request<T>(method: string, path: string, options: RequestOptions = {}) {
      let url = `${deps.base}/api/v1/w/${deps.pk}${path}`;
      if (options.query) {
        const q = new URLSearchParams();
        for (const [k, v] of Object.entries(options.query))
          if (v !== undefined) q.set(k, String(v));
        const s = q.toString();
        if (s) url += `?${s}`;
      }
      return send<T>(method, url, options, 0);
    },
    lookupInvite<T>(inviteToken: string) {
      return send<T>(
        "POST",
        `${deps.base}/api/v1/invites/lookup`,
        { body: { token: inviteToken }, anonymous: true },
        0,
      );
    },
    setToken(next) {
      token = next;
    },
  };
}
