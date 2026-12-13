import { Hono } from "hono";
import { type V1Env, who } from "../middleware";
import * as h from "./comment-handlers";
import type { V1Deps } from "./context";

// The dashboard inbox (comments design §7, §8.2): Mine, Following and Mentions across every
// project of the person, or one with `?projectId`. Users and guests; API keys 403.

export function inboxRoutes(deps: V1Deps) {
  const app = new Hono<V1Env>();

  app.get("/inbox", async (c) => {
    const w = await who(c, deps);
    return h.inboxList(c, deps, { w, project: null });
  });

  app.get("/inbox/counts", async (c) => {
    const w = await who(c, deps);
    return h.inboxCounts(c, deps, { w, project: null });
  });

  return app;
}
