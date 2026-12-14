import type { ErrorCode } from "@overmark/shared";
import { fileSize } from "../lib/bytes";
import { type ApiFailure, isFailure } from "./client";

// The text for every error the dashboard can meet (dashboard design §4.2). The server's own
// `message` is never shown: these are the dashboard's words, by code.

export const NETWORK_TEXT = "Couldn’t reach Overmark. Try again.";
export const GENERIC_TEXT = "Something went wrong. Try again.";

const rateLimited = (f: ApiFailure | null) =>
  f?.retryAfter
    ? `Too many requests. Try again in ${f.retryAfter} s.`
    : "Too many requests. Try again in a moment.";

/** Every /api/v1 code (the shared `ERROR_CODES`), so a new one cannot be missed (unit test). */
export const API_MESSAGES: Record<ErrorCode, string | ((f: ApiFailure | null) => string)> = {
  validation: "That couldn’t be saved. Check the fields and try again.",
  unauthenticated: "You were signed out. Sign in again.",
  invalid_api_key: "You were signed out. Sign in again.",
  sign_in_required: "Sign in or create an account to accept this invite.",
  subscription_required: "This organization is read-only. Check billing with the owner.",
  two_factor_required: "Complete two-factor authentication to continue.",
  billing_unavailable: "Billing isn’t available right now. Try again later.",
  plan_limit_reached: "This organization has reached its plan’s limit.",
  forbidden: "You can’t do that any more. The page has been updated.",
  read_only: "You can’t do that any more. The page has been updated.",
  csrf: "This request was blocked. Reload the page and try again.",
  origin_not_allowed: "This request was blocked. Reload the page and try again.",
  captcha_required: GENERIC_TEXT,
  screenshots_off: "Screenshots are off.",
  storage_off: "File storage is off on this instance.",
  invite_email_mismatch: "This invite is for another email address.",
  fresh_session_required: "Sign in again to confirm it’s you, then try again.",
  not_found: "This no longer exists.",
  invite_not_found: "This invite link doesn’t work.",
  email_disabled: "Email isn’t set up on this instance.",
  conflict: "Someone else changed this. Reload and try again.",
  slug_taken: "That address is taken.",
  owner_required: "The owner can’t be removed. Transfer ownership first.",
  already_member: "They already have this access or more.",
  limit_reached: "This project already has the most webhooks it can have.",
  invite_unavailable: "This invite isn’t available any more.",
  payload_too_large: "That’s too long to send.",
  unsupported_media_type: GENERIC_TEXT,
  rate_limited: rateLimited,
  internal: NETWORK_TEXT,
  busy: NETWORK_TEXT,
  storage_unavailable: "Screenshot storage isn’t working right now. Try again later.",
};

/** Better Auth's codes on the account screens. */
export const AUTH_MESSAGES: Record<string, string> = {
  INVALID_EMAIL_OR_PASSWORD: "Email or password is wrong.",
  EMAIL_NOT_VERIFIED: "Confirm your email address first. We sent you a new link.",
  PASSWORD_TOO_SHORT: "Use 10 to 128 characters.",
  PASSWORD_TOO_LONG: "Use 10 to 128 characters.",
  INVALID_PASSWORD: "That’s not your current password.",
  SIGNUP_CLOSED: "Sign-up on this instance is by invitation only.",
  USER_ALREADY_EXISTS: "An account with this email already exists. Sign in instead.",
  USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL:
    "An account with this email already exists. Sign in instead.",
  INVALID_TOKEN: "This reset link has expired or was used. Ask for a new one.",
  TOKEN_EXPIRED: "This reset link has expired or was used. Ask for a new one.",
  INVALID_EMAIL: "Enter an email address like name@example.com",
};

/** The text for any failure (or unknown error). */
export function messageFor(error: unknown): string {
  if (!isFailure(error)) return GENERIC_TEXT;
  if (error.code === "network") return NETWORK_TEXT;
  if (error.status === 429) return rateLimited(error);
  if (error.code === "subscription_required") return readOnlyMessage(error.details.reason);
  if (error.code === "conflict" || error.code === "plan_limit_reached") {
    const { limit, max, used } = error.details;
    if (typeof max === "number" && typeof used === "number") {
      if (limit === "projects") return projectLimit(used, max);
      if (limit === "storageBytes")
        return `You use ${fileSize(used)} of ${fileSize(max)} of screenshot storage. Delete screenshots${max < 50 * 1024 ** 3 ? " or choose a larger plan" : ""}.`;
      if (limit === "unpaidOrganizations")
        return `You own ${used} organizations without subscriptions. The limit is ${max}. Subscribe or transfer ownership of one first.`;
    }
  }
  const authText = AUTH_MESSAGES[error.code];
  if (authText) return authText;
  const text = API_MESSAGES[error.code as ErrorCode];
  if (typeof text === "function") return text(error);
  if (text) return text;
  if (error.status >= 500) return NETWORK_TEXT;
  return GENERIC_TEXT;
}

export function readOnlyMessage(reason: unknown) {
  const why =
    reason === "trial_ended"
      ? "The trial ended."
      : reason === "canceled"
        ? "The subscription ended."
        : reason === "past_due"
          ? "Payment is overdue."
          : reason === "suspended"
            ? "This organization is suspended."
            : "There’s no active plan.";
  return `${why} This organization is read-only.`;
}
export function projectLimit(used: number, max: number, ask?: string) {
  return `You have ${used} projects. This plan includes ${max}. ${ask ? `Ask ${ask} to delete a project${max === 5 ? " or upgrade to Agency for 50" : ""}.` : max === 5 ? "Upgrade to Agency for 50 or delete a project." : "Delete a project before creating another."}`;
}
