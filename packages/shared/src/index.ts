import { z } from "zod";

export * from "./permissions";

export const healthResponseSchema = z.object({
  status: z.enum(["ok", "error"]),
  version: z.string(),
  /** "error": the database did not answer. */
  db: z.enum(["ok", "error"]),
  /** "pending": the database is behind this build; "unknown": could not check (db down). */
  migrations: z.enum(["ok", "pending", "unknown"]),
  /** File storage for screenshots; never changes `status` (screenshots design §1.6). */
  storage: z.enum(["ok", "error", "off"]),
});

export type HealthResponse = z.infer<typeof healthResponseSchema>;

/** Every error code the API answers with, by HTTP status (design §8.1). */
export const ERROR_CODES = {
  validation: 400,
  unauthenticated: 401,
  invalid_api_key: 401,
  sign_in_required: 401,
  subscription_required: 402,
  two_factor_required: 403,
  billing_unavailable: 502,
  plan_limit_reached: 402,
  forbidden: 403,
  read_only: 403,
  csrf: 403,
  origin_not_allowed: 403,
  captcha_required: 403,
  screenshots_off: 403,
  storage_off: 403,
  invite_email_mismatch: 403,
  fresh_session_required: 403,
  not_found: 404,
  invite_not_found: 404,
  email_disabled: 404,
  conflict: 409,
  slug_taken: 409,
  owner_required: 409,
  already_member: 409,
  limit_reached: 409,
  invite_unavailable: 410,
  payload_too_large: 413,
  unsupported_media_type: 415,
  rate_limited: 429,
  internal: 500,
  busy: 503,
  storage_unavailable: 503,
} as const;

export type ErrorCode = keyof typeof ERROR_CODES;

export const apiErrorSchema = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
    details: z.record(z.string(), z.unknown()).optional(),
  }),
});

/** The JSON body of every error response. */
export type ApiErrorBody = z.infer<typeof apiErrorSchema>;

/** Thrown by services and routes; `app.onError` turns it into an `ApiErrorBody` response. */
export class ApiError extends Error {
  readonly status: (typeof ERROR_CODES)[ErrorCode];
  constructor(
    readonly code: ErrorCode,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "ApiError";
    this.status = ERROR_CODES[code];
  }

  toBody(): ApiErrorBody {
    return {
      error: {
        code: this.code,
        message: this.message,
        ...(this.details ? { details: this.details } : {}),
      },
    };
  }
}

export * from "./api";
export * from "./comments";
export * from "./domains";
export { LOGO_LIMITS, type LogoType } from "./limits";
export * from "./mentions";
export * from "./notifications";
export * from "./page-url";
export * from "./project-settings";
export * from "./text";
export * from "./thread-link";
export * from "./webhooks";

/** The checkout stores this copy verbatim alongside the server timestamp. */
export const CHECKOUT_CONSENT =
  "I’m buying Overmark Cloud for a business, not as a consumer, and I agree to the Terms.";
/** Shown under the checkout checkbox; not part of the stored consent. */
export const CHECKOUT_CONSENT_HELP =
  "Overmark Cloud is for business use only. Freelancers and sole traders count as businesses.";
/** Where the consent links when the instance has no `OVERMARK_TERMS_URL`. */
export const CLOUD_TERMS_URL = "https://overmark.io/terms";
/** List prices in USD before tax, per Polar product. */
export const PLAN_PRICES = {
  studio: { month: 19, year: 190 },
  agency: { month: 59, year: 590 },
} as const;
