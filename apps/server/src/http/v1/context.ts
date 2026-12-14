import type { Db } from "@overmark/db";
import type { Action, Resource } from "@overmark/shared";
import { ApiError } from "@overmark/shared";
import type { Auth } from "../../auth/auth";
import type { Polar } from "../../billing/polar";
import type { Config } from "../../config";
import type { Events } from "../../events";
import type { Logger } from "../../logger";
import type { Mailer } from "../../mail/types";
import { type Authorized, authorize, type InstanceAccessLog } from "../../permissions/authorize";
import type { Plans } from "../../plans";
import type { Storage } from "../../storage/types";
import type { Resolver } from "../../webhooks/ssrf";
import type { WebhookWorker } from "../../webhooks/worker";
import type { Captcha } from "../captcha";
import type { Who } from "../middleware";
import type { Limiter } from "../rate-limit";

/** What every /api/v1 router gets. */
export interface V1Deps {
  polar?: Polar;
  db: Db;
  auth: Auth;
  config: Config;
  mailer: Mailer;
  plans: Plans;
  limiter: Limiter;
  instanceAccess: InstanceAccessLog;
  /** Comment events (comments design §9); emitted inside each change's transaction. */
  events: Events;
  /** Checked when a public guest is created (comments design §8.5). */
  captcha: Captcha;
  /** For work that runs after the response (the widget's "seen on" write, SA7). */
  logger: Logger;
  /** Screenshot files (screenshots design §1). */
  storage: Storage;
  /**
   * The webhook worker (test sends, redelivery pokes) and the DNS the URL check uses (MCP and
   * webhooks design §3.4, §3.6).
   */
  webhooks: { worker: WebhookWorker; resolve?: Resolver };
}

/**
 * `authorize` for a row the actor has already been shown (loaded through their access): a
 * refusal there is 403, not 404. Used where an organization-level action is reached through a
 * project route (per-project branding), so a project admin sees "forbidden", not "not found".
 */
export async function authorizeVisible(
  deps: V1Deps,
  w: Who,
  action: Action,
  resource: Resource,
): Promise<Authorized> {
  try {
    return await authorize(deps, w, action, resource);
  } catch (error) {
    if (error instanceof ApiError && error.code === "not_found") {
      throw new ApiError("forbidden", "You do not have permission to do this.");
    }
    throw error;
  }
}
