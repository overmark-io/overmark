import type { DbOrTx } from "@overmark/db";
import { ApiError } from "@overmark/shared";
import { getAdminId } from "../services/instance";

export const FACTOR_PATHS = new Set([
  "/two-factor/enable",
  "/two-factor/verify-totp",
  "/two-factor/verify-backup-code",
  "/two-factor/generate-backup-codes",
  "/two-factor/disable",
]);

export function requireFactor(admin: boolean, enabled: unknown, verified: unknown) {
  if (admin && !enabled)
    throw new ApiError("two_factor_required", "Set up two-factor authentication to continue.", {
      reason: "enroll",
    });
  if (enabled && !verified)
    throw new ApiError(
      "two_factor_required",
      "Sign in again with your authenticator or a backup code.",
      { reason: "sign_in" },
    );
}

/** Pending enrollment is allowed only on the account endpoints needed to complete it. */
export async function guardAccount(
  db: DbOrTx,
  path: string,
  auth: { user: { id: string }; session: object },
) {
  const admin = (await getAdminId(db)) === auth.user.id;
  const enabled = "twoFactorEnabled" in auth.user && auth.user.twoFactorEnabled;
  const verified = "twoFactorVerified" in auth.session && auth.session.twoFactorVerified;
  if (admin && path === "/two-factor/disable")
    throw new ApiError("forbidden", "The instance admin must use two-factor authentication.");
  if (enabled && path === "/two-factor/enable")
    throw new ApiError("conflict", "Two-factor authentication is already enabled.");
  requireFactor(
    admin && path !== "/two-factor/enable" && path !== "/two-factor/verify-totp",
    enabled,
    verified,
  );
}
