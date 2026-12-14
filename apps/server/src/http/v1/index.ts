import { Hono } from "hono";
import { billingRoutes } from "../../billing/routes";
import { meRoutes } from "../me";
import { noStore, type V1Env } from "../middleware";
import { commentRoutes } from "./comments";
import type { V1Deps } from "./context";
import { emailPreviewRoutes } from "./email-previews";
import { inboxRoutes } from "./inbox";
import { instanceRoutes } from "./instance";
import { inviteRoutes } from "./invites";
import { logoRoutes } from "./logos";
import { meSessionRoutes } from "./me-sessions";
import { notificationRoutes } from "./notifications";
import { organizationRoutes } from "./organizations";
import { projectRoutes } from "./projects";
import { webhookRoutes } from "./webhooks";
import { widgetRoutes } from "./widget";

export type { V1Deps } from "./context";

/** Every route of design §8.2 and comments design §8.2, mounted at /api/v1 before the /api/* catch-all. */
export function v1Routes(deps: V1Deps) {
  const app = new Hono<V1Env>();
  app.use(noStore);
  // First: its middleware (bearer only, widget CORS) applies to /w/* alone.
  app.route("/", widgetRoutes(deps));
  app.route("/", inviteRoutes(deps));
  app.route("/", meRoutes(deps));
  app.route("/", meSessionRoutes(deps));
  app.route("/", notificationRoutes(deps));
  app.route("/", instanceRoutes(deps));
  if (deps.polar) app.route("/", billingRoutes(deps, deps.polar));
  app.route("/", organizationRoutes(deps));
  app.route("/", projectRoutes(deps));
  app.route("/", webhookRoutes(deps));
  app.route("/", commentRoutes(deps));
  app.route("/", inboxRoutes(deps));
  app.route("/", logoRoutes(deps));
  app.route("/", emailPreviewRoutes(deps));
  return app;
}
