/**
 * An error as it may appear in a log line. A failed Drizzle query carries the statement and
 * its parameters in `message`, `stack` and `params`; parameters can hold email payloads with
 * reset or invite links, so for those only the database's own code and message are kept.
 */
export interface SafeError {
  type: string;
  message: string;
  code?: string;
  stack?: string;
}

function isQueryError(error: Error): boolean {
  return "params" in error || error.message.startsWith("Failed query:");
}

export function safeError(error: unknown): SafeError {
  if (!(error instanceof Error))
    return { type: typeof error, message: String(error).slice(0, 500) };
  if (isQueryError(error)) {
    const cause = error.cause instanceof Error ? error.cause : null;
    const code = (cause as { code?: unknown } | null)?.code;
    return {
      type: "query",
      message: cause?.message ?? "database query failed",
      ...(typeof code === "string" ? { code } : {}),
    };
  }
  const code = (error as { code?: unknown }).code;
  return {
    type: error.name,
    message: error.message,
    ...(typeof code === "string" ? { code } : {}),
    ...(error.stack ? { stack: error.stack } : {}),
  };
}
