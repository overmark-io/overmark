import * as S from "../core/strings";

// Failures of the widget API, and the widget's own text for each (widget design §4.8). The
// server's `error.message` is never shown.

export class ApiFailure extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details: Record<string, unknown> | null = null,
    /** Seconds, from `error.details.retryAfter` (the header is not readable across origins). */
    readonly retryAfter: number | null = null,
  ) {
    super(message);
    this.name = "ApiFailure";
  }
}

export const isFailure = (e: unknown): e is ApiFailure => e instanceof ApiFailure;

/** The widget's message for a failure, where no more specific text is given. */
export function messageFor(failure: ApiFailure, context: "reply" | "other" = "other"): string {
  switch (failure.code) {
    case "validation":
      return failure.details && "mentions" in failure.details
        ? S.errors.mentions
        : S.errors.validation;
    case "conflict":
      return context === "reply" ? S.errors.conflict : S.errors.validation;
    case "plan_limit_reached":
      return S.errors.plan;
    case "payload_too_large":
      return S.errors.tooLarge;
    case "rate_limited":
      return S.errors.rateLimited(failure.retryAfter ?? 60);
    case "forbidden":
      return S.errors.forbidden;
    default:
      return S.errors.unreachable;
  }
}
