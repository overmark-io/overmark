import { AsyncLocalStorage } from "node:async_hooks";
import { type DbOrTx, schema } from "@overmark/db";
import { APIError } from "better-auth/api";
import { and, eq, gt, isNull, lt, or, sql } from "drizzle-orm";
import type { Config } from "../config";
import { getAdminId, getSettings } from "../services/instance";
import { hashToken } from "../tokens";

const { invite } = schema;

/** Header a new person signs up with when they hold a link invite (design §6.4). */
export const INVITE_HEADER = "x-overmark-invite";

/**
 * Set by `mintSession` around its Better Auth calls: the user it creates is let through the
 * gate, and the magic-link callback hands the token back instead of sending an email.
 */
export interface GrantScope {
  grant: true;
  token?: string;
}
export const grantScope = new AsyncLocalStorage<GrantScope>();

/** An invite that can still be used: not revoked, not expired, not used up. */
const usable = () =>
  and(
    isNull(invite.revokedAt),
    gt(invite.expiresAt, sql`now()`),
    or(isNull(invite.maxUses), lt(invite.uses, invite.maxUses)),
  );

/**
 * Whether a new account with this email may be created (design §4.3). Rules, in order:
 * mintSession; first account (only `INSTANCE_ADMIN_EMAIL` when set); open sign-up; a pending
 * email invite for the address; a valid link invite in the `x-overmark-invite` header.
 */
export async function signupAllowed(
  db: DbOrTx,
  config: Pick<Config, "instanceAdminEmail" | "cloud">,
  email: string,
  headers: Headers | null | undefined,
): Promise<boolean> {
  if (grantScope.getStore()?.grant) return true;
  const address = email.toLowerCase();

  if ((await getAdminId(db)) === null) {
    // Before the admin exists and the address is pinned, nobody else may register first.
    if (config.instanceAdminEmail) return address === config.instanceAdminEmail;
    return true;
  }

  if ((await getSettings(db, config)).signup === "open") return true;

  const [emailInvite] = await db
    .select({ id: invite.id })
    .from(invite)
    .where(and(eq(invite.email, address), usable()))
    .limit(1);
  if (emailInvite) return true;

  const token = headers?.get(INVITE_HEADER)?.trim();
  if (token) {
    const [linkInvite] = await db
      .select({ id: invite.id })
      .from(invite)
      .where(and(eq(invite.tokenHash, hashToken(token)), isNull(invite.email), usable()))
      .limit(1);
    if (linkInvite) return true;
  }
  return false;
}

export function signupClosedError() {
  return new APIError("FORBIDDEN", {
    code: "SIGNUP_CLOSED",
    message: "Sign-up on this instance is by invitation only.",
  });
}
