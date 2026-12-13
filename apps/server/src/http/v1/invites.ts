import { ApiError, inviteAcceptBody, inviteGuestBody, inviteLookupBody } from "@overmark/shared";
import { Hono } from "hono";
import { trustedOrigins } from "../../auth/auth";
import * as invites from "../../services/invites";
import { clientIp } from "../client-ip";
import { invitesCors, jsonBody, type V1Env, write } from "../middleware";
import type { V1Deps } from "./context";

// Public invite endpoints (design §6.3–§6.5). Tokens arrive only in JSON bodies, never in URLs.

export function inviteRoutes(deps: V1Deps) {
  const { db, config } = deps;
  const app = new Hono<V1Env>();
  app.use("/invites/*", invitesCors);

  const ip = (c: Parameters<typeof clientIp>[0]) => clientIp(c, config.trustedProxyHops);

  app.post("/invites/lookup", async (c) => {
    deps.limiter.hit("inviteLookup", ip(c) ?? "unknown");
    const { token } = await jsonBody(c, inviteLookupBody);
    return c.json(await invites.lookup(db, token, deps.config.publicUrl));
  });

  app.post("/invites/accept", async (c) => {
    deps.limiter.hit("inviteAccept", ip(c) ?? "unknown");
    const {
      w,
      body: { token, name },
    } = await write(c, deps, inviteAcceptBody);
    if (w.actor.type === "api_key" || w.actor.type === "guest") {
      throw new ApiError("forbidden", "Accept an invite as a signed-in person.");
    }
    const result = await invites.accept(
      deps,
      w.actor.type === "user" && w.resolved.user
        ? {
            type: "user",
            userId: w.actor.userId,
            email: w.resolved.user.email,
            label: w.label ?? w.resolved.user.email,
            ip: w.ip,
          }
        : { type: "anonymous", ip: w.ip },
      token,
      name,
    );
    const { session, ...rest } = result;
    if (session) {
      c.header("Set-Cookie", session.setCookie, { append: true });
      return c.json({ ...rest, session: { token: session.token } });
    }
    return c.json(rest);
  });

  app.post("/invites/guest", async (c) => {
    deps.limiter.hit("inviteAccept", ip(c) ?? "unknown");
    const { token, name } = await jsonBody(c, inviteGuestBody);
    const created = await invites.joinAsGuest(deps, token, name, {
      origin: c.req.header("origin") ?? null,
      ownOrigins: trustedOrigins(config),
      ip: ip(c),
    });
    return c.json(created, 201);
  });

  return app;
}
