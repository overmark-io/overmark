// The one way the dashboard talks to /api/v1 (dashboard design §2.3). Same origin, cookie
// session, never cached by the browser. Errors become `ApiFailure`; the server's `message` is
// kept for logs only and never shown (§4.2).

export interface ApiFailureInit {
  status: number;
  code: string;
  details?: Record<string, unknown>;
  retryAfter?: number | null;
}

export class ApiFailure extends Error {
  readonly status: number;
  readonly code: string;
  readonly details: Record<string, unknown>;
  /** Seconds, from `Retry-After` or `details.retryAfter`. */
  readonly retryAfter: number | null;
  constructor(init: ApiFailureInit) {
    super(`${init.status} ${init.code}`);
    this.name = "ApiFailure";
    this.status = init.status;
    this.code = init.code;
    this.details = init.details ?? {};
    this.retryAfter = init.retryAfter ?? null;
  }
}

export const isFailure = (e: unknown): e is ApiFailure => e instanceof ApiFailure;

export interface RequestOptions {
  body?: unknown;
  query?: Record<string, string | number | boolean | null | undefined>;
  signal?: AbortSignal;
  headers?: Record<string, string>;
  /** A raw body with its type instead of JSON (logo uploads, notifications design §6.3). */
  bytes?: { data: Blob; type: string };
}

/** Called for every 401 (except where a caller opts out); the session module sets it. */
let onUnauthenticated: ((failure: ApiFailure) => void) | null = null;
export function setUnauthenticatedHandler(fn: ((failure: ApiFailure) => void) | null): void {
  onUnauthenticated = fn;
}

const BUSY_RETRY_MAX_S = 5;

function retryAfterOf(res: Response, details: Record<string, unknown>): number | null {
  // Better Auth sends `X-Retry-After`; our API `Retry-After`.
  const header = res.headers.get("retry-after") ?? res.headers.get("x-retry-after");
  if (header && /^\d+$/.test(header.trim())) return Number(header.trim());
  const fromBody = details.retryAfter;
  return typeof fromBody === "number" && Number.isFinite(fromBody) ? Math.ceil(fromBody) : null;
}

/** Turns a non-2xx response of either API into an `ApiFailure`. */
export async function failureOf(res: Response): Promise<ApiFailure> {
  let code = "internal";
  let details: Record<string, unknown> = {};
  try {
    const body = (await res.json()) as {
      error?: { code?: unknown; details?: unknown };
      code?: unknown;
    };
    // /api/v1: { error: { code, message, details } }; Better Auth: { code, message }.
    const inner: { code?: unknown; details?: unknown } =
      body.error && typeof body.error === "object" ? body.error : body;
    if (typeof inner.code === "string" && inner.code) code = inner.code;
    if (inner.details && typeof inner.details === "object") {
      details = inner.details as Record<string, unknown>;
    }
  } catch {
    // Not JSON (a proxy's error page): the status decides below.
  }
  // Both APIs throttle with 429; Better Auth's body carries no stable code for it.
  if (res.status === 429) code = "rate_limited";
  return new ApiFailure({
    status: res.status,
    code,
    details,
    retryAfter: retryAfterOf(res, details),
  });
}

function buildUrl(base: string, path: string, query: RequestOptions["query"]): string {
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(query ?? {})) {
    if (v !== undefined && v !== null && v !== "") params.set(k, String(v));
  }
  const qs = params.toString();
  return `${base}${path}${qs ? `?${qs}` : ""}`;
}

export async function request<T>(
  base: string,
  method: string,
  path: string,
  options: RequestOptions & { quiet401?: boolean } = {},
): Promise<T> {
  const url = buildUrl(base, path, options.query);
  const hasBody = options.body !== undefined;
  const contentType = options.bytes ? options.bytes.type : hasBody ? "application/json" : null;
  const init: RequestInit = {
    method,
    credentials: "same-origin",
    cache: "no-store",
    headers: {
      Accept: "application/json",
      ...(contentType ? { "Content-Type": contentType } : {}),
      ...options.headers,
    },
    body: options.bytes ? options.bytes.data : hasBody ? JSON.stringify(options.body) : undefined,
    signal: options.signal,
  };
  let res: Response;
  for (let attempt = 0; ; attempt++) {
    try {
      res = await fetch(url, init);
    } catch (error) {
      if ((error as { name?: string }).name === "AbortError") throw error;
      throw new ApiFailure({ status: 0, code: "network" });
    }
    // One retry of a busy GET after the server's hint (max 5 s); writes are never repeated.
    if (res.status === 503 && method === "GET" && attempt === 0) {
      const failure = await failureOf(res.clone());
      if (failure.code === "busy") {
        const wait = Math.min(failure.retryAfter ?? 1, BUSY_RETRY_MAX_S);
        await new Promise((r) => setTimeout(r, wait * 1000));
        continue;
      }
    }
    break;
  }
  if (res.status === 204) return undefined as T;
  if (!res.ok) {
    const failure = await failureOf(res);
    if (
      failure.code === "two_factor_required" &&
      base === "/api/v1" &&
      !["/two-factor", "/forgot-password", "/reset-password", "/check-email"].includes(
        location.pathname,
      )
    ) {
      if (failure.details.reason === "enroll") location.replace("/two-factor");
      else void import("../auth-restart").then((m) => m.restart());
    }
    if (failure.status === 401 && !options.quiet401) onUnauthenticated?.(failure);
    throw failure;
  }
  const text = await res.text();
  return (text ? JSON.parse(text) : undefined) as T;
}

/** `/api/v1` + path. */
export function api<T>(
  method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE",
  path: string,
  options: RequestOptions & { quiet401?: boolean } = {},
): Promise<T> {
  return request<T>("/api/v1", method, path, options);
}

/** `/api/v1` + path with a raw body of `type` (a logo); the answer is JSON like `api`. */
export function requestBytes<T>(
  method: "PUT" | "POST",
  path: string,
  data: Blob,
  type: string,
): Promise<T> {
  return request<T>("/api/v1", method, path, { bytes: { data, type } });
}
