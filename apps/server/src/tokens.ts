import { createHash, randomBytes } from "node:crypto";

/**
 * Invite, guest, widget connect code and widget token (widget design §4.6), guest email code and
 * confirmation (notifications design §4.2).
 */
export type TokenPrefix = "omi_" | "omg_" | "omc_" | "omw_" | "omx_" | "ome_";

/** `prefix` + 256 random bits, URL-safe. Shown once; only `hashToken(token)` is stored. */
export function generateToken(prefix: TokenPrefix): string {
  return `${prefix}${randomBytes(32).toString("base64url")}`;
}

/** SHA-256 hex. A fast unsalted hash is right for random 256-bit tokens. */
export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}
