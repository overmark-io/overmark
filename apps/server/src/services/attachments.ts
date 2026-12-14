import { createHash } from "node:crypto";
import { type Db, type DbOrTx, newId, schema } from "@overmark/db";
import {
  type Actor,
  ApiError,
  can,
  type Decision,
  parseProjectSettings,
  SCREENSHOT_LIMITS,
  type ScreenshotType,
  type Upload,
} from "@overmark/shared";
import { and, asc, count, eq, isNotNull, isNull, sql } from "drizzle-orm";
import { recheckActor, refusal } from "../permissions/recheck";
import type { Plans } from "../plans";
import { assertWritable } from "../plans";
import { sanitizeImage } from "../storage/image-sanitize";
import { screenshotKey } from "../storage/keys";
import type { Storage, StoredObject } from "../storage/types";
import { checkImage } from "../storage/validate";
import { projectResource } from "./access";
import type { Caller } from "./audit";
import { type LoadedThread, loadThread } from "./comments/access";
import { principalOfCaller } from "./comments/principal";

// Uploads and attachments (screenshots design §3, §5). An upload is a pending attachment row
// plus its file; a comment claims it in its own transaction (comments.ts). Files are written
// only after the row commits, and a row deleted for any reason tombstones its key through the
// trigger of migration 0011, so nothing here deletes files except the race of §3.3 step 9.

const { attachment, project } = schema;

export type AttachmentRow = typeof attachment.$inferSelect;

/** The one answer for a missing, hidden or pending attachment (§5.1). */
export const noSuchAttachment = () => new ApiError("not_found", "No such attachment.");

const imageRefused = () =>
  new ApiError("validation", "Invalid image.", {
    issues: [
      {
        path: ["image"],
        message: "not a WebP, PNG or JPEG image of at most 4096 × 4096 pixels",
      },
    ],
  });

export const screenshotsOff = () =>
  new ApiError("screenshots_off", "Screenshots are off on this instance.");

const projectScreenshotsOff = () =>
  new ApiError("screenshots_off", "Screenshots are off for this project.");

export const storageUnavailable = () =>
  new ApiError(
    "storage_unavailable",
    "Screenshot storage is not available right now. Try again later.",
    { retryAfter: 30 },
  );

export interface PreparedImage {
  bytes: Uint8Array;
  type: ScreenshotType;
  width: number;
  height: number;
  sha256: string;
}

/** §3.3 step 5: the header check, then metadata stripped and hashed. 400 when refused. */
export function prepareImage(raw: Uint8Array, declared: ScreenshotType): PreparedImage {
  const checked = checkImage(raw, declared);
  if (!checked.ok) throw imageRefused();
  let bytes: Uint8Array;
  try {
    bytes = sanitizeImage(raw, declared);
  } catch {
    // The header passed but the segments behind it do not parse (review R5): the uploader's
    // fault, so 400, not 500.
    throw imageRefused();
  }
  return {
    bytes,
    type: declared,
    width: checked.info.width,
    height: checked.info.height,
    sha256: createHash("sha256").update(bytes).digest("hex"),
  };
}

/** §3.3 step 6: refuse before any transaction when storage cannot take a file. */
export function assertStorageWorks(storage: Storage): void {
  const state = storage.state().state;
  if (state === "off") throw screenshotsOff();
  if (state === "error") throw storageUnavailable();
}

export interface UploadDeps {
  db: Db;
  storage: Storage;
  plans: Plans;
}

export function toUpload(row: AttachmentRow): Upload {
  return {
    id: row.id,
    contentType: row.contentType as ScreenshotType,
    width: row.width,
    height: row.height,
    size: row.size,
    expiresAt: (row.expiresAt ?? row.createdAt).toISOString(),
  };
}

/**
 * §3.3 steps 7–9. In one transaction: the project `FOR SHARE`, the `comment.create` re-check on
 * the caller's locked roles, the project's switch, the pending cap, the plan quota, the pending
 * row. After commit, the file; on failure the row goes again (its key is tombstoned) and the
 * answer is 503. Then the row must still exist, else the file is deleted and the answer is 404.
 * `onWritten` runs inside the transaction once the row is written (a per-project budget).
 */
export async function createUpload(
  deps: UploadDeps,
  by: Caller,
  target: { organizationId: string; projectId: string },
  image: PreparedImage,
  onWritten?: () => void,
): Promise<Upload> {
  const me = principalOfCaller(by);
  const row = await deps.db.transaction(async (tx) => {
    const [projectRow] = await tx
      .select()
      .from(project)
      .where(
        and(eq(project.id, target.projectId), eq(project.organizationId, target.organizationId)),
      )
      .for("share");
    if (!projectRow) throw new ApiError("not_found", "No such project.");
    const resource = projectResource(projectRow);
    const actor = await recheckActor(tx, by, resource);
    const decision = can(actor, "comment.create", resource);
    if (!decision.allowed) throw refusal(decision.reason);
    if (by.billing)
      await assertWritable(tx, projectRow.organizationId, "attachment.create", by.billing);
    if (!parseProjectSettings(projectRow.settings).capture.screenshots) {
      throw projectScreenshotsOff();
    }
    await assertPendingRoom(tx, me);
    const limit = (await deps.plans.getLimits(tx, projectRow.organizationId)).storageBytes;
    if (limit !== null) {
      // One writer per organization at a time, so two uploads cannot both fit the last bytes.
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${`overmark:storage:${projectRow.organizationId}`}, 0))`,
      );
      const [used] = await tx
        .select({ bytes: sql<string>`coalesce(sum(${attachment.size}), 0)` })
        .from(attachment)
        .innerJoin(project, eq(project.id, attachment.projectId))
        .where(eq(project.organizationId, projectRow.organizationId));
      await deps.plans.assertRoom(
        tx,
        projectRow.organizationId,
        "storageBytes",
        Number(used?.bytes ?? 0),
        image.bytes.length,
      );
    }
    const id = newId();
    const [inserted] = await tx
      .insert(attachment)
      .values({
        id,
        projectId: projectRow.id,
        kind: "screenshot",
        storageKey: screenshotKey(projectRow.organizationId, projectRow.id, id, image.type),
        contentType: image.type,
        width: image.width,
        height: image.height,
        size: image.bytes.length,
        sha256: image.sha256,
        uploaderType: me.type,
        uploaderId: me.id,
        expiresAt: sql`now() + make_interval(mins => ${SCREENSHOT_LIMITS.pendingMinutes})`,
      })
      .returning();
    if (!inserted) throw new Error("attachment insert returned nothing");
    onWritten?.();
    return inserted;
  });

  try {
    await deps.storage.put(row.storageKey, image.bytes, image.type);
  } catch {
    // The trigger tombstones the key, in case part of an object landed. A PUT whose answer
    // timed out may still land after the GC's first delete, so the tombstone is pushed back
    // (review R11).
    await deps.db.delete(attachment).where(eq(attachment.id, row.id));
    await lateTombstone(deps.db, row.storageKey);
    throw storageUnavailable();
  }

  const [still] = await deps.db
    .select({ id: attachment.id })
    .from(attachment)
    .where(eq(attachment.id, row.id));
  if (!still) {
    // The project went (or the sweeper ran) while the file was written: no row, no file.
    await deps.storage.delete(row.storageKey).catch(() => {});
    // Whether or not that delete worked, the GC tries again later (review R11).
    await lateTombstone(deps.db, row.storageKey);
    throw new ApiError("not_found", "No such project.");
  }
  return toUpload(row);
}

/** How long after a failed or doubtful write the GC deletes the key once more (review R11). */
export const LATE_TOMBSTONE = "2 minutes";

/**
 * A tombstone for `key` due in `LATE_TOMBSTONE`, replacing an earlier due time: a write that
 * failed on our side may still land in the bucket after the GC's first delete.
 */
async function lateTombstone(db: Db, key: string): Promise<void> {
  await db.execute(sql`
    insert into storage_deletion (storage_key, next_attempt_at)
    values (${key}, now() + ${LATE_TOMBSTONE}::interval)
    on conflict (storage_key) do update set next_attempt_at = excluded.next_attempt_at`);
}

/** At most `pendingPerPrincipal` unclaimed uploads; 429 with the wait for the oldest. */
async function assertPendingRoom(tx: DbOrTx, me: { type: string; id: string }): Promise<void> {
  const pending = await tx
    .select({ expiresAt: attachment.expiresAt })
    .from(attachment)
    .where(
      and(
        isNull(attachment.commentId),
        eq(attachment.uploaderType, me.type),
        eq(attachment.uploaderId, me.id),
        sql`${attachment.expiresAt} > now()`,
      ),
    )
    .orderBy(asc(attachment.expiresAt))
    .limit(SCREENSHOT_LIMITS.pendingPerPrincipal);
  if (pending.length < SCREENSHOT_LIMITS.pendingPerPrincipal) return;
  const oldest = pending[0]?.expiresAt?.getTime() ?? Date.now() + 60_000;
  const retryAfter = Math.max(1, Math.ceil((oldest - Date.now()) / 1000));
  throw new ApiError(
    "rate_limited",
    "Too many screenshots waiting to be sent; send or wait for them to expire.",
    { retryAfter },
  );
}

export interface ReadAttachment {
  row: Pick<AttachmentRow, "id" | "commentId" | "contentType" | "size" | "sha256" | "storageKey">;
  thread: LoadedThread;
  /** The allowed `comment.read` decision (`via: "instance"` is noted by the serve route). */
  decision: Extract<Decision, { allowed: true }>;
}

/**
 * §5.1 steps 2–3: an attached row, then its thread through `loadThread` (the project through the
 * actor's access, `visibleComments` in the statement). Missing, pending, hidden and another
 * project's (with `withinProject`) are the same 404.
 */
export async function findAttachment(
  db: DbOrTx,
  actor: Actor,
  attachmentId: string,
  withinProject?: string,
): Promise<ReadAttachment> {
  const [row] = await db
    .select({
      id: attachment.id,
      commentId: attachment.commentId,
      contentType: attachment.contentType,
      size: attachment.size,
      sha256: attachment.sha256,
      storageKey: attachment.storageKey,
    })
    .from(attachment)
    .where(and(eq(attachment.id, attachmentId), isNotNull(attachment.commentId)));
  if (!row?.commentId) throw noSuchAttachment();
  let thread: LoadedThread;
  try {
    thread = await loadThread(db, actor, row.commentId, withinProject);
  } catch (error) {
    if (error instanceof ApiError && error.code === "not_found") throw noSuchAttachment();
    throw error;
  }
  const decision = can(actor, "comment.read", thread.project.resource);
  if (!decision.allowed) throw noSuchAttachment();
  return { row, thread, decision };
}

/**
 * The image of an attachment `actor` may see, for agents and MCP (screenshots design §5.4):
 * the visibility check of the serve route, then the bytes. null when the file is missing.
 */
export async function readAttachment(
  db: DbOrTx,
  storage: Storage,
  actor: Actor,
  attachmentId: string,
): Promise<{ contentType: ScreenshotType; object: StoredObject } | null> {
  const { row } = await findAttachment(db, actor, attachmentId);
  const object = await storage.get(row.storageKey);
  return object ? { contentType: row.contentType as ScreenshotType, object } : null;
}

/** Attached files and their bytes, for the instance status (§1.6). */
export async function storageUsage(db: DbOrTx): Promise<{ files: number; bytes: number }> {
  const [row] = await db
    .select({ files: count(), bytes: sql<string>`coalesce(sum(${attachment.size}), 0)` })
    .from(attachment)
    .where(isNotNull(attachment.commentId));
  return { files: row?.files ?? 0, bytes: Number(row?.bytes ?? 0) };
}
