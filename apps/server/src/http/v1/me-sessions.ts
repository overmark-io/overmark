import { ApiError } from "@overmark/shared";
import type { Context } from "hono";
import { Hono } from "hono";
import * as sessions from "../../services/sessions";
import { pathId, type V1Env, type Who, who, write } from "../middleware";
import type { V1Deps } from "./context";

// The caller's own dashboard and widget sign-ins (dashboard design SA2). Better Auth's
// `/list-sessions` is not used: it returns each session's raw token to page script.

export function meSessionRoutes(deps: V1Deps) {
  const { db } = deps;
  const app = new Hono<V1Env>();

  /** A person signed in with a session (cookie or signed bearer); keys and guests are refused. */
  const person = (w: Who): { userId: string; sessionId: string | null } => {
    if (w.actor.type === "anonymous") throw new ApiError("unauthenticated", "Sign in first.");
    if (
      w.actor.type !== "user" ||
      (w.resolved.authMethod !== "cookie" && w.resolved.authMethod !== "bearer")
    ) {
      throw new ApiError("forbidden", "Only a signed-in person has sessions.");
    }
    return { userId: w.actor.userId, sessionId: w.resolved.sessionId ?? null };
  };

  app.get("/me/sessions", async (c) => {
    const me = person(await who(c, deps));
    return c.json(await sessions.listOwn(db, me.userId, me.sessionId));
  });

  const notFound = () => new ApiError("not_found", "No such session.");

  app.delete("/me/sessions/:sessionId", async (c: Context<V1Env>) => {
    const { w } = await write(c, deps, null);
    const me = person(w);
    const removed = await sessions.revokeOwn(db, me.userId, pathId(c, "sessionId"), me.sessionId);
    if (!removed) throw notFound();
    return c.body(null, 204);
  });

  app.delete("/me/widget-sessions/:id", async (c: Context<V1Env>) => {
    const { w } = await write(c, deps, null);
    const me = person(w);
    if (!(await sessions.revokeOwnWidget(db, me.userId, pathId(c, "id")))) throw notFound();
    return c.body(null, 204);
  });

  return app;
}
