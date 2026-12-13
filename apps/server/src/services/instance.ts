import { type Db, type DbOrTx, schema } from "@overmark/db";
import { ApiError } from "@overmark/shared";
import { and, eq, isNull, notExists, sql } from "drizzle-orm";
import type { Config } from "../config";
import { type Caller, record, SYSTEM_CALLER } from "./audit";
import {
  countApiKeysCreatedBy,
  countJoinedThrough,
  type JoinedThroughInvites,
} from "./organizations";

// The single instance admin and the instance-wide settings (design §3.1, §4). There is
// deliberately no function that adds, removes or shares the admin: it is claimed once and
// can only be transferred.

const { apikey, instanceSetting, invite, member, projectMember, user } = schema;

const ADMIN_KEY = "instance_admin";
const SETTINGS_KEY = "settings";

export interface InstanceSettings {
  signup: "open" | "invite";
  orgCreation: "anyone" | "instance_admin";
}

/** The admin's user id, or null before anyone claimed it. One primary-key lookup, no cache. */
export async function getAdminId(db: DbOrTx): Promise<string | null> {
  const [row] = await db
    .select({ value: instanceSetting.value })
    .from(instanceSetting)
    .where(eq(instanceSetting.key, ADMIN_KEY));
  const userId = (row?.value as { userId?: unknown } | undefined)?.userId;
  return typeof userId === "string" ? userId : null;
}

/**
 * Makes the oldest account (or the one with `INSTANCE_ADMIN_EMAIL`) the instance admin if
 * there is none yet. With email on, only an account whose address is verified can claim, so
 * an unproven sign-up never holds the role (review C1). Runs after every user insert, after an
 * address becomes verified, and once at boot; the primary key on `instance_setting.key` decides
 * any race. Returns the new admin's id when this call claimed.
 */
export async function claimAdmin(
  db: Db,
  config: Pick<Config, "instanceAdminEmail">,
  options: { emailEnabled: boolean },
): Promise<string | null> {
  const email = config.instanceAdminEmail;
  return db.transaction(async (tx) => {
    const rows = await tx.execute<{ user_id: string }>(sql`
      INSERT INTO instance_setting (key, value)
      SELECT ${ADMIN_KEY}, jsonb_build_object('userId', id)
      FROM "user"
      WHERE (${email}::text IS NULL OR lower(email) = lower(${email}::text))
        AND (NOT ${options.emailEnabled}::boolean OR email_verified)
      ORDER BY created_at ASC, id ASC
      LIMIT 1
      ON CONFLICT (key) DO NOTHING
      RETURNING value->>'userId' AS user_id
    `);
    const userId = rows[0]?.user_id ?? null;
    if (userId) {
      await record(tx, SYSTEM_CALLER, {
        action: "instance.claim",
        targetType: "user",
        targetId: userId,
      });
    }
    return userId;
  });
}

/**
 * The one boot warning while nobody holds the instance admin role (accepted risk H1): without
 * SMTP nothing proves a mailbox, so `INSTANCE_ADMIN_EMAIL` alone does not stop a stranger who
 * knows or guesses the address.
 */
export function noAdminWarning(
  config: Pick<Config, "instanceAdminEmail" | "smtp"> & Partial<Pick<Config, "mailCaptureDir">>,
): string {
  const who = config.instanceAdminEmail
    ? `the first account to sign up as ${config.instanceAdminEmail}`
    : "the first account to sign up";
  return config.smtp || config.mailCaptureDir
    ? `no instance admin yet: ${who} becomes it once its email address is confirmed`
    : `no instance admin yet and email is off: ${who} becomes it with no proof of the address; sign up now`;
}

/**
 * Review N9: an instance admin claimed while email was off stays admin, unverified, after SMTP
 * is switched on. Returns the boot warning for that state, or null.
 */
export async function unverifiedAdminWarning(
  db: DbOrTx,
  options: { emailEnabled: boolean },
): Promise<string | null> {
  if (!options.emailEnabled) return null;
  const adminId = await getAdminId(db);
  if (!adminId) return null;
  const [row] = await db
    .select({ emailVerified: user.emailVerified })
    .from(user)
    .where(eq(user.id, adminId));
  if (!row || row.emailVerified) return null;
  return 'the instance admin\'s email address is not confirmed (the role was claimed while email was off): use "forgot password" with that address once to confirm it and set a password; see SELF-HOSTING.md';
}

/**
 * Hands the role from `by` (the current admin) to another user, in one statement, so there is
 * never zero or two admins. The route also requires a fresh session (design §4.2).
 */
export interface TransferResult extends JoinedThroughInvites {
  admin: { id: string; name: string; email: string };
  /** Invites the old admin had made on the strength of the instance role, now revoked. */
  invitesRevoked: number;
  /** API keys the old admin created in organizations they are not a member of; they keep working. */
  apiKeysCreated: number;
}

export async function transferAdmin(
  db: Db,
  by: Caller,
  toUserId: string,
  options: { emailEnabled: boolean },
): Promise<TransferResult> {
  return db.transaction(async (tx) => {
    const [target] = await tx
      .select({
        id: user.id,
        name: user.name,
        email: user.email,
        emailVerified: user.emailVerified,
      })
      .from(user)
      .where(eq(user.id, toUserId));
    if (!target) throw new ApiError("validation", "No such user.");
    if (target.id === by.id) {
      throw new ApiError("validation", "You are already the instance admin.");
    }
    if (options.emailEnabled && !target.emailVerified) {
      throw new ApiError("validation", "The new instance admin must have a verified email.");
    }
    const updated = await tx
      .update(instanceSetting)
      .set({ value: { userId: target.id }, updatedAt: new Date() })
      .where(
        sql`${instanceSetting.key} = ${ADMIN_KEY} AND ${instanceSetting.value}->>'userId' = ${by.id}`,
      )
      .returning({ key: instanceSetting.key });
    if (updated.length === 0) {
      throw new ApiError("conflict", "The instance admin has changed in the meantime.");
    }
    const oldAdmin = by.id as string;
    // Review N3, V6: what the old admin made on the strength of the instance role. Invites in
    // organizations they are not a member of, except project invites in a project where they
    // hold a project role (that role still backs them, as an organization membership does).
    const restedOnRole = and(
      eq(invite.invitedBy, oldAdmin),
      notExists(
        tx
          .select({ one: sql`1` })
          .from(member)
          .where(
            and(eq(member.organizationId, invite.organizationId), eq(member.userId, oldAdmin)),
          ),
      ),
      notExists(
        tx
          .select({ one: sql`1` })
          .from(projectMember)
          .where(
            and(eq(projectMember.projectId, invite.projectId), eq(projectMember.userId, oldAdmin)),
          ),
      ),
    );
    const revoked = await tx
      .update(invite)
      .set({ revokedAt: new Date() })
      .where(and(restedOnRole, isNull(invite.revokedAt)))
      .returning({ id: invite.id });
    // Reported, not taken back (like an organization removal): people and guests in through
    // those invites, and keys the old admin created in organizations they are not a member of.
    const joined = await countJoinedThrough(tx, restedOnRole);
    const apiKeysCreated = await countApiKeysCreatedBy(
      tx,
      sql`not exists (select 1 from ${member} where ${member.organizationId} = ${apikey.referenceId} and ${member.userId} = ${oldAdmin})`,
      oldAdmin,
    );
    const counts = { invitesRevoked: revoked.length, apiKeysCreated, ...joined };
    await record(tx, by, {
      action: "instance.transfer",
      targetType: "user",
      targetId: target.id,
      meta: { from: by.id, to: target.id, ...counts },
    });
    return { admin: { id: target.id, name: target.name, email: target.email }, ...counts };
  });
}

export function defaultSettings(config: Pick<Config, "cloud">): InstanceSettings {
  return config.cloud
    ? { signup: "open", orgCreation: "anyone" }
    : { signup: "invite", orgCreation: "instance_admin" };
}

const SIGNUP = ["open", "invite"] as const;
const ORG_CREATION = ["anyone", "instance_admin"] as const;

/** Stored settings over the defaults; unknown or missing fields fall back to the default. */
export async function getSettings(
  db: DbOrTx,
  config: Pick<Config, "cloud">,
): Promise<InstanceSettings> {
  const defaults = defaultSettings(config);
  const [row] = await db
    .select({ value: instanceSetting.value })
    .from(instanceSetting)
    .where(eq(instanceSetting.key, SETTINGS_KEY));
  const stored = (row?.value ?? {}) as Partial<Record<keyof InstanceSettings, unknown>>;
  return {
    signup: SIGNUP.find((v) => v === stored.signup) ?? defaults.signup,
    orgCreation: ORG_CREATION.find((v) => v === stored.orgCreation) ?? defaults.orgCreation,
  };
}

export async function updateSettings(
  db: Db,
  by: Caller,
  config: Pick<Config, "cloud">,
  patch: Partial<InstanceSettings>,
): Promise<InstanceSettings> {
  return db.transaction(async (tx) => {
    // Lock the row (when there is one) so concurrent updates apply one after another.
    await tx.execute(sql`SELECT 1 FROM instance_setting WHERE key = ${SETTINGS_KEY} FOR UPDATE`);
    // Who may sign up is access: only while the caller still holds the role (review N2).
    const adminId = await tx.execute<{ user_id: string | null }>(
      sql`SELECT value->>'userId' AS user_id FROM instance_setting WHERE key = ${ADMIN_KEY} FOR SHARE`,
    );
    if (by.type !== "user" || adminId[0]?.user_id !== by.id) {
      throw new ApiError("forbidden", "You do not have permission to do this.");
    }
    const before = await getSettings(tx, config);
    const after: InstanceSettings = { ...before, ...definedOnly(patch) };
    await tx
      .insert(instanceSetting)
      .values({ key: SETTINGS_KEY, value: after })
      .onConflictDoUpdate({
        target: instanceSetting.key,
        set: { value: after, updatedAt: new Date() },
      });
    const changed = Object.fromEntries(
      (Object.keys(after) as (keyof InstanceSettings)[])
        .filter((key) => after[key] !== before[key])
        .map((key) => [key, { from: before[key], to: after[key] }]),
    );
    if (Object.keys(changed).length > 0) {
      await record(tx, by, { action: "instance.settings.update", meta: { changed } });
    }
    return after;
  });
}

function definedOnly<T extends object>(value: T): Partial<T> {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as Partial<T>;
}
