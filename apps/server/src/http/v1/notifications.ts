import { ApiError, notificationSettingsBody } from "@overmark/shared";
import { Hono } from "hono";
import { callerFor } from "../../permissions/authorize";
import * as prefs from "../../services/notification-prefs";
import { type V1Env, type Who, who, write } from "../middleware";
import type { V1Deps } from "./context";

// A user's notification settings (notifications design §3.2). Users signed in with a session
// only: guests, widget tokens and API keys are refused.

export function notificationRoutes(deps: V1Deps) {
  const { db } = deps;
  const app = new Hono<V1Env>();

  const person = (w: Who) => {
    if (w.actor.type === "anonymous") throw new ApiError("unauthenticated", "Sign in first.");
    if (
      w.actor.type !== "user" ||
      (w.resolved.authMethod !== "cookie" && w.resolved.authMethod !== "bearer")
    ) {
      throw new ApiError("forbidden", "Only a signed-in person has notification settings.");
    }
    return w.actor.userId;
  };

  app.get("/me/notifications", async (c) => {
    const userId = person(await who(c, deps));
    return c.json(await prefs.getSettings(db, userId, deps.mailer.enabled));
  });

  app.put("/me/notifications", async (c) => {
    const { w, body } = await write(c, deps, notificationSettingsBody);
    const userId = person(w);
    deps.limiter.hit("notificationPrefs", userId);
    const caller = callerFor(
      w,
      { allowed: true, via: "organization", role: null },
      deps.config.billing,
    );
    return c.json(await prefs.putSettings(db, caller, body, deps.mailer.enabled));
  });

  return app;
}
