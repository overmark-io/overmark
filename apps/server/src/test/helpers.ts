import { type Db, newId, schema } from "@overmark/db";
import type { Events } from "../events";
import { createLimiter } from "../http/rate-limit";
import type { Caller } from "../services/audit";
import { hashToken } from "../tokens";
import { TEST_RATE_LIMITS } from "./harness";

export function userCaller(userId: string, email = `${userId}@x.test`): Caller {
  return {
    billing: false,
    type: "user",
    id: userId,
    label: email,
    via: "organization",
    ip: "203.0.113.7",
  };
}

/** Polls until `check` returns a truthy value (Better Auth sends emails after the response). */
export async function waitFor<T>(
  check: () => T | undefined | null | false | Promise<T | undefined | null | false>,
  timeoutMs = 2000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error("waitFor: timed out");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

/** Inserts a project row directly (projects get their service in part C). */
export async function insertProject(
  db: Db,
  organizationId: string,
  name = "Site",
): Promise<string> {
  const id = newId();
  await db.insert(schema.project).values({ id, organizationId, name, publicKey: `pk_${newId()}` });
  return id;
}

/** Inserts an invite row directly (invites get their service in part C). Returns the token. */
export async function insertInvite(
  db: Db,
  values: {
    organizationId: string;
    projectId?: string | null;
    email?: string | null;
    role?: string;
    expiresAt?: Date;
    maxUses?: number | null;
    uses?: number;
    revokedAt?: Date | null;
  },
): Promise<string> {
  const token = `omi_${newId()}${newId()}`;
  await db.insert(schema.invite).values({
    id: newId(),
    organizationId: values.organizationId,
    projectId: values.projectId ?? null,
    role: values.role ?? (values.projectId ? "reporter" : "admin"),
    email: values.email ?? null,
    tokenHash: hashToken(token),
    expiresAt: values.expiresAt ?? new Date(Date.now() + 86_400_000),
    maxUses: values.maxUses === undefined ? (values.email ? 1 : null) : values.maxUses,
    uses: values.uses ?? 0,
    revokedAt: values.revokedAt ?? null,
  });
  return token;
}

/** What the comment and removal services take, for tests that call them directly. */
export function serviceDeps(t: { db: Db; events: Events; config: { publicUrl: string } }) {
  return {
    db: t.db,
    events: t.events,
    limiter: createLimiter(TEST_RATE_LIMITS),
    config: { publicUrl: t.config.publicUrl },
  };
}
