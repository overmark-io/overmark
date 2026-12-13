import { WEBHOOK_LIMITS } from "@overmark/shared/limits";

// Retry timing and the auto-disable rule (MCP and webhooks design §3.4), pure so the boundaries
// are unit-tested.

/** Seconds to wait after failed attempt `attempts` (1-based), before any `Retry-After`. */
export function backoffSeconds(attempts: number): number {
  const list = WEBHOOK_LIMITS.backoffSeconds;
  return list[Math.min(Math.max(attempts, 1), list.length) - 1] ?? list[0];
}

/**
 * The wait before the next attempt: the backoff, or for 429/503 a longer `Retry-After` of at
 * most an hour (a longer one is capped there).
 */
export function retryDelaySeconds(
  attempts: number,
  status: number | null,
  retryAfter: number | null,
): number {
  const base = backoffSeconds(attempts);
  if ((status === 429 || status === 503) && retryAfter !== null) {
    return Math.max(base, Math.min(retryAfter, WEBHOOK_LIMITS.retryAfterMaxSeconds));
  }
  return base;
}

/** Whether a failed attempt is the last one. */
export function isFinalAttempt(attempts: number): boolean {
  return attempts >= WEBHOOK_LIMITS.maxAttempts;
}

/** 72 h without a success since the first failure, and at least 10 failed attempts. */
export function shouldAutoDisable(failingSince: Date | null, failures: number, now: Date): boolean {
  if (failingSince === null) return false;
  const hours = (now.getTime() - failingSince.getTime()) / 3_600_000;
  return hours >= WEBHOOK_LIMITS.disableAfterHours && failures >= WEBHOOK_LIMITS.disableMinFailures;
}
