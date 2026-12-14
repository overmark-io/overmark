// Config for the Better Auth CLI, used only to generate packages/db/src/auth-schema.ts:
//
//   pnpm --filter @overmark/server auth:generate
//
// It needs the same plugins as the server and nothing else; callbacks are stubs and no database
// connection is made.
import { drizzleAdapter } from "@better-auth/drizzle-adapter";
import { betterAuth } from "better-auth";
import { authPlugins, factorFields } from "./src/auth/plugins";

export const auth = betterAuth({
  database: drizzleAdapter({}, { provider: "pg" }),
  emailAndPassword: { enabled: true },
  rateLimit: { storage: "database" },
  session: { additionalFields: factorFields },
  plugins: authPlugins({ cloud: true, sendMagicLink: async () => {} }),
});
