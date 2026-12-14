import type { DbOrTx } from "@overmark/db";
import {
  type Action,
  type Actor,
  ApiError,
  can,
  type Decision,
  type Resource,
} from "@overmark/shared";
import { type Caller, record } from "../services/audit";

// The one place a request's actor meets the permission check (design §5.4). REST routes, and
// later the widget API and MCP, call `authorize` before any service; routes never compare
// roles themselves.

export type Allowed = Extract<Decision, { allowed: true }>;

/** Who is asking, as the HTTP layer resolved it. */
export interface RequestActor {
  actor: Actor;
  /** Email, key name or guest name; kept in the audit log. */
  label: string | null;
  ip: string | null;
}

export interface AuthorizeDeps {
  config: { billing: Caller["billing"] };
  db: DbOrTx;
  instanceAccess: InstanceAccessLog;
}

export interface Authorized {
  decision: Allowed;
  /** For the services' audit rows. */
  caller: Caller;
}

const STATUS_FOR = {
  unauthenticated: () => new ApiError("unauthenticated", "Sign in or send an API key."),
  forbidden: () => new ApiError("forbidden", "You do not have permission to do this."),
  read_only: () => new ApiError("read_only", "This API key is read-only."),
  not_found: () => new ApiError("not_found", "Not found."),
} as const;

export function callerFor(ra: RequestActor, decision: Allowed, billing: Caller["billing"]): Caller {
  const { actor } = ra;
  switch (actor.type) {
    case "user":
      return {
        type: "user",
        id: actor.userId,
        label: ra.label ?? actor.userId,
        via: decision.via,
        ip: ra.ip,
        billing,
      };
    case "api_key":
      return {
        type: "api_key",
        id: actor.keyId,
        label: ra.label ?? actor.keyId,
        via: decision.via,
        ip: ra.ip,
        billing,
      };
    case "guest":
      return {
        type: "guest",
        id: actor.guestId,
        label: ra.label ?? "guest",
        via: decision.via,
        ip: ra.ip,
        billing,
      };
    case "anonymous":
      throw new Error("callerFor: anonymous actors are never allowed");
  }
}

/** `can()`, turned into 401/403/404 on refusal; returns the decision and the audit `Caller`. */
export async function authorize(
  deps: AuthorizeDeps,
  ra: RequestActor,
  action: Action,
  resource: Resource,
): Promise<Authorized> {
  const decision = can(ra.actor, action, resource);
  if (!decision.allowed) throw STATUS_FOR[decision.reason]();
  const caller = callerFor(ra, decision, deps.config.billing);
  // Every allowed step of the instance admin into an organization that is not theirs is
  // noted, whatever the method: a write that changes nothing writes no audit row of its own.
  if (decision.via === "instance" && resource.type !== "instance" && ra.actor.type === "user") {
    await deps.instanceAccess.note(deps.db, caller, resource.organizationId, action);
  }
  return { decision, caller };
}

export const INSTANCE_ACCESS_WINDOW_MS = 15 * 60 * 1000;

/**
 * `instance.access` rows for the instance admin acting inside an organization they are not a
 * member of (design §5.5, deviation D6): at most one per admin, organization and 15 minutes
 * per process.
 */
export interface InstanceAccessLog {
  note(db: DbOrTx, caller: Caller, organizationId: string, action: Action): Promise<void>;
}

export function createInstanceAccessLog(now: () => number = Date.now): InstanceAccessLog {
  const last = new Map<string, number>();
  return {
    async note(db, caller, organizationId, action) {
      const key = `${caller.id}|${organizationId}`;
      const t = now();
      const prev = last.get(key);
      if (prev !== undefined && t - prev < INSTANCE_ACCESS_WINDOW_MS) return;
      last.set(key, t);
      if (last.size > 10_000) {
        for (const [k, v] of last) if (t - v >= INSTANCE_ACCESS_WINDOW_MS) last.delete(k);
      }
      await record(db, caller, {
        action: "instance.access",
        organizationId,
        meta: { first: action },
      });
    },
  };
}
