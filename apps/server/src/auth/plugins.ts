import { apiKey } from "@better-auth/api-key";
import { bearer } from "better-auth/plugins/bearer";
import { type MagicLinkOptions, magicLink } from "better-auth/plugins/magic-link";
import { organization } from "better-auth/plugins/organization";
import { twoFactor } from "better-auth/plugins/two-factor";
import { ac, roles } from "./access";

export const API_KEY_PREFIX = "omk_";
export const API_KEY_RATE_LIMIT = { timeWindow: 60_000, maxRequests: 600 };
export const MAGIC_LINK_EXPIRES_IN_SECONDS = 600;

export interface AuthPluginDeps {
  cloud: boolean;
  sendMagicLink: MagicLinkOptions["sendMagicLink"];
}

/**
 * Every Better Auth plugin Overmark uses. Shared by the server (`auth.ts`) and the schema
 * generator (`auth.cli.ts`), so the generated tables always match what runs.
 */
export function authPlugins(deps: AuthPluginDeps) {
  return [
    organization({ ac, roles, creatorRole: "owner" }),
    apiKey({
      references: "organization",
      defaultPrefix: API_KEY_PREFIX,
      enableMetadata: true,
      rateLimit: { enabled: true, ...API_KEY_RATE_LIMIT },
      keyExpiration: { defaultExpiresIn: null },
    }),
    magicLink({
      expiresIn: MAGIC_LINK_EXPIRES_IN_SECONDS,
      storeToken: "hashed",
      sendMagicLink: deps.sendMagicLink,
    }),
    ...(deps.cloud ? [twoFactor({ issuer: "Overmark" })] : []),
    bearer({ requireSignature: true }),
  ];
}

// Set only by the server on plugin-created sessions, never by the client. Other sessions
// (including those from before enrollment) are not evidence of a second factor.
export const factorFields = {
  twoFactorVerified: { type: "boolean", required: false, input: false, defaultValue: false },
} as const;
