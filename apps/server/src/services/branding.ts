import { createHash } from "node:crypto";
import { type Db, type DbOrTx, newId, schema } from "@overmark/db";
import { ApiError, LOGO_LIMITS, type LogoType } from "@overmark/shared";
import { inkHex } from "@overmark/shared/tokens";
import type { BrandingLogo } from "@overmark/shared/types";
import { and, eq, isNull, or, sql } from "drizzle-orm";
import { recheck } from "../permissions/recheck";
import { assertWritable } from "../plans";
import { sanitizeImage } from "../storage/image-sanitize";
import { logoKey } from "../storage/keys";
import type { Storage } from "../storage/types";
import { checkImage } from "../storage/validate";
import { type Caller, record } from "./audit";

// Brand name, color and logo for emails (later also the invite page and widget), set per
// organization with an optional per-project override (design §3.7, §9.4). Logos (notifications
// design §6) are stored by the step-6 drivers under `logos/<org>/<logoId>.<ext>` and served from
// the public, immutable `/api/v1/logos/<logoId>`; a replaced or removed file is tombstoned by the
// trigger of migration 0013.

const { branding, project } = schema;

/** What every email and page needs: never null, falls back to Overmark's own. */
export interface Branding {
  brandName: string;
  color: string;
  logoUrl: string | null;
}

/** One stored row as the API shows it: null fields inherit. */
export interface StoredBranding {
  brandName: string | null;
  color: string | null;
  logoUrl: string | null;
  /** The facts of this row's own logo; null when it has none (and inherits). */
  logo: BrandingLogo | null;
}

export interface BrandingView {
  branding: StoredBranding;
  /** What emails for this organization or project actually use. */
  resolved: Branding;
}

export const OVERMARK_BRANDING: Branding = {
  brandName: "Overmark",
  color: inkHex,
  logoUrl: null,
};

export const COLOR_PATTERN = /^#[0-9a-fA-F]{6}$/;
const BRAND_NAME_MAX = 60;

/** The organization default (`projectId` absent) or one project's override. */
export interface BrandingTarget {
  organizationId: string;
  projectId?: string | null;
}

export interface BrandingPatch {
  brandName?: string | null;
  color?: string | null;
}

type Row = typeof branding.$inferSelect;

const EMPTY: StoredBranding = { brandName: null, color: null, logoUrl: null, logo: null };

/** The public URL of a logo: unguessable, immutable (a new upload is a new id). */
export const logoUrl = (publicUrl: string, logoId: string) => `${publicUrl}/api/v1/logos/${logoId}`;

function toStored(row: Row | undefined, publicUrl: string): StoredBranding {
  if (!row) return EMPTY;
  const hasLogo = row.logoId !== null && row.logoStorageKey !== null;
  return {
    brandName: row.brandName,
    color: row.color,
    logoUrl: hasLogo ? logoUrl(publicUrl, row.logoId as string) : null,
    logo: hasLogo
      ? {
          width: row.logoWidth ?? 0,
          height: row.logoHeight ?? 0,
          size: row.logoSize ?? 0,
          contentType: row.logoContentType as LogoType,
        }
      : null,
  };
}

function merge(...layers: StoredBranding[]): Branding {
  const pick = <K extends keyof Branding>(key: K) =>
    layers.find((layer) => layer[key] !== null)?.[key] ?? OVERMARK_BRANDING[key];
  return {
    brandName: pick("brandName") as string,
    color: pick("color") as string,
    logoUrl: pick("logoUrl"),
  };
}

/** The organization's default row and, when asked, the project's row, in one query. */
async function loadRows(
  db: DbOrTx,
  organizationId: string | null,
  projectId: string | null,
): Promise<{ org: Row | undefined; proj: Row | undefined }> {
  const orgId =
    organizationId ??
    (projectId
      ? sql`(select ${project.organizationId} from ${project} where ${project.id} = ${projectId})`
      : null);
  if (orgId === null) return { org: undefined, proj: undefined };
  const rows = await db
    .select()
    .from(branding)
    .where(
      or(
        and(isNull(branding.projectId), eq(branding.organizationId, orgId)),
        projectId ? eq(branding.projectId, projectId) : undefined,
      ),
    );
  return {
    org: rows.find((row) => row.projectId === null),
    proj: projectId ? rows.find((row) => row.projectId === projectId) : undefined,
  };
}

/**
 * Field by field: the project's row, then the organization's default, then Overmark's.
 * With neither id (account emails) the defaults apply. `projectId` alone is enough: the
 * organization is read from the project.
 */
export async function resolveBranding(
  db: DbOrTx,
  target: { organizationId?: string | null; projectId?: string | null },
  options: { publicUrl: string },
): Promise<Branding> {
  const { org, proj } = await loadRows(db, target.organizationId ?? null, target.projectId ?? null);
  return merge(toStored(proj, options.publicUrl), toStored(org, options.publicUrl));
}

async function assertProjectInOrganization(db: DbOrTx, target: BrandingTarget): Promise<void> {
  if (!target.projectId) return;
  const [row] = await db
    .select({ id: project.id })
    .from(project)
    .where(
      and(eq(project.id, target.projectId), eq(project.organizationId, target.organizationId)),
    );
  if (!row) throw new ApiError("not_found", "No such project.");
}

/** The stored row for `target` (nulls inherit) and what it resolves to. */
export async function get(
  db: DbOrTx,
  target: BrandingTarget,
  publicUrl: string,
): Promise<BrandingView> {
  await assertProjectInOrganization(db, target);
  const { org, proj } = await loadRows(db, target.organizationId, target.projectId ?? null);
  const own = toStored(target.projectId ? proj : org, publicUrl);
  return {
    branding: own,
    resolved: target.projectId ? merge(own, toStored(org, publicUrl)) : merge(own),
  };
}

function cleanPatch(patch: BrandingPatch): BrandingPatch {
  const out: BrandingPatch = {};
  if (patch.brandName !== undefined) {
    const name = patch.brandName?.trim() ?? null;
    if (name !== null && (name.length === 0 || name.length > BRAND_NAME_MAX)) {
      throw new ApiError(
        "validation",
        `The brand name must be 1 to ${BRAND_NAME_MAX} characters, or null to inherit.`,
      );
    }
    out.brandName = name;
  }
  if (patch.color !== undefined) {
    if (patch.color !== null && !COLOR_PATTERN.test(patch.color)) {
      throw new ApiError("validation", "The color must look like #2563EB, or null to inherit.");
    }
    out.color = patch.color?.toUpperCase() ?? null;
  }
  return out;
}

/**
 * Review V1: the rows a branding write changes first, then the caller's right as it is now, not
 * as the route saw it, so a removal that commits while this waits is seen. Order: the
 * organization (key share, what the insert's foreign key takes anyway; an organization delete
 * holds it for update and is waited for here, not in the middle), then the branding row when it
 * exists, then `recheck`'s membership rows. Returns the row as it was.
 */
async function lockForWrite(
  tx: DbOrTx,
  by: Caller,
  target: BrandingTarget,
  operation?: "delete",
): Promise<Row | undefined> {
  const projectId = target.projectId ?? null;
  await tx.execute(
    sql`select 1 from "organization" where id = ${target.organizationId} for key share`,
  );
  await tx
    .select({ id: branding.id })
    .from(branding)
    .where(
      projectId
        ? eq(branding.projectId, projectId)
        : and(eq(branding.organizationId, target.organizationId), isNull(branding.projectId)),
    )
    .for("update");
  await recheck(
    tx,
    by,
    "org.branding",
    {
      type: "organization",
      organizationId: target.organizationId,
    },
    { operation },
  );
  await assertProjectInOrganization(tx, target);
  const { org, proj } = await loadRows(tx, target.organizationId, projectId);
  return projectId ? proj : org;
}

/** Inserts the target's row with `set`, or updates the existing one (partial unique indexes). */
async function upsert(
  tx: DbOrTx,
  target: BrandingTarget,
  set: Partial<typeof branding.$inferInsert>,
): Promise<void> {
  const projectId = target.projectId ?? null;
  const updatedAt = new Date();
  await tx
    .insert(branding)
    .values({ id: newId(), organizationId: target.organizationId, projectId, ...set, updatedAt })
    .onConflictDoUpdate(
      projectId
        ? {
            target: branding.projectId,
            targetWhere: sql`${branding.projectId} is not null`,
            set: { ...set, updatedAt },
          }
        : {
            target: branding.organizationId,
            targetWhere: sql`${branding.projectId} is null`,
            set: { ...set, updatedAt },
          },
    );
}

const auditTarget = (target: BrandingTarget) => ({
  action: "org.branding",
  organizationId: target.organizationId,
  projectId: target.projectId ?? null,
  targetType: target.projectId ? "project" : "organization",
  targetId: target.projectId ?? target.organizationId,
});

/**
 * Sets the given fields of the organization default or a project override; absent fields stay,
 * null clears (inherits). Audited as `org.branding`. The route authorises the actor; the
 * caller's right is checked again inside the transaction (review V1).
 */
export async function put(
  db: Db,
  by: Caller,
  target: BrandingTarget,
  patch: BrandingPatch,
  publicUrl: string,
): Promise<BrandingView> {
  const set = cleanPatch(patch);
  return db.transaction(async (tx) => {
    const before = toStored(await lockForWrite(tx, by, target), publicUrl);
    const changed = Object.fromEntries(
      (Object.keys(set) as (keyof BrandingPatch)[])
        .filter((key) => set[key] !== before[key])
        .map((key) => [key, { from: before[key], to: set[key] }]),
    );
    if (Object.keys(changed).length > 0) {
      await upsert(tx, target, set);
      await record(tx, by, { ...auditTarget(target), meta: { changed } });
    }
    return get(tx, target, publicUrl);
  });
}

// Logos (notifications design §6.2).

export const logoRefused = () =>
  new ApiError(
    "validation",
    "Use a PNG, JPEG or WebP image of at most 256 KB and 2048 × 2048 pixels.",
    { issues: [{ path: ["logo"], message: "not a PNG, JPEG or WebP logo within the limits" }] },
  );

const storageOff = () =>
  new ApiError("storage_off", "File storage is off on this instance, so logos can't be uploaded.");

const logoStorageUnavailable = () =>
  new ApiError("storage_unavailable", "File storage is not available right now. Try again later.", {
    retryAfter: 30,
  });

export interface PreparedLogo {
  bytes: Uint8Array;
  type: LogoType;
  width: number;
  height: number;
  sha256: string;
}

/** The header check against `LOGO_LIMITS`, then metadata stripped and hashed. 400 when refused. */
export function prepareLogo(raw: Uint8Array, declared: LogoType): PreparedLogo {
  const checked = checkImage(raw, declared, LOGO_LIMITS);
  if (!checked.ok) throw logoRefused();
  let bytes: Uint8Array;
  try {
    bytes = sanitizeImage(raw, declared);
  } catch {
    throw logoRefused();
  }
  return {
    bytes,
    type: declared,
    width: checked.info.width,
    height: checked.info.height,
    sha256: createHash("sha256").update(bytes).digest("hex"),
  };
}

/** Refuse before writing anything when storage cannot take a file. */
export function assertLogoStorage(storage: Storage): void {
  const state = storage.state().state;
  if (state === "off") throw storageOff();
  if (state === "error") throw logoStorageUnavailable();
}

/** A new logo file's tombstone is due this long after the upload starts. */
export const LOGO_TOMBSTONE = "15 minutes";

export interface LogoDeps {
  db: Db;
  storage: Storage;
  publicUrl: string;
}

/**
 * Stores `logo` and points the target's row at it (§6.2 order): (1) a tombstone for the new key
 * due in 15 minutes, so a crash anywhere later leaves no orphan; (2) the file, outside any
 * transaction; (3) one transaction that locks and re-checks like `put`, sets the logo columns
 * (the trigger tombstones the old key), drops the new key's tombstone and audits.
 */
export async function putLogo(
  deps: LogoDeps,
  by: Caller,
  target: BrandingTarget,
  logo: PreparedLogo,
): Promise<BrandingView> {
  if (by.billing) await assertWritable(deps.db, target.organizationId, "org.branding", by.billing);
  assertLogoStorage(deps.storage);
  const logoId = newId();
  const key = logoKey(target.organizationId, logoId, logo.type);
  await deps.db.execute(sql`
    insert into storage_deletion (storage_key, next_attempt_at)
    values (${key}, now() + ${LOGO_TOMBSTONE}::interval)
    on conflict (storage_key) do update set next_attempt_at = excluded.next_attempt_at`);
  try {
    await deps.storage.put(key, logo.bytes, logo.type);
  } catch {
    throw logoStorageUnavailable();
  }
  return deps.db.transaction(async (tx) => {
    const before = await lockForWrite(tx, by, target);
    await upsert(tx, target, {
      logoStorageKey: key,
      logoId,
      logoContentType: logo.type,
      logoWidth: logo.width,
      logoHeight: logo.height,
      logoSize: logo.bytes.length,
      logoSha256: logo.sha256,
    });
    await tx.execute(sql`delete from storage_deletion where storage_key = ${key}`);
    await record(tx, by, {
      ...auditTarget(target),
      meta: { changed: { logo: { from: before?.logoId ?? null, to: logoId } } },
    });
    return get(tx, target, deps.publicUrl);
  });
}

/** Removes the target's own logo (the trigger tombstones the file). No logo: unchanged. */
export async function removeLogo(
  db: Db,
  by: Caller,
  target: BrandingTarget,
  publicUrl: string,
): Promise<BrandingView> {
  return db.transaction(async (tx) => {
    const before = await lockForWrite(tx, by, target, "delete");
    if (before?.logoId) {
      await tx
        .update(branding)
        .set({
          logoStorageKey: null,
          logoId: null,
          logoContentType: null,
          logoWidth: null,
          logoHeight: null,
          logoSize: null,
          logoSha256: null,
          updatedAt: new Date(),
        })
        .where(eq(branding.id, before.id));
      await record(tx, by, {
        ...auditTarget(target),
        meta: { changed: { logo: { from: before.logoId, to: null } } },
      });
    }
    return get(tx, target, publicUrl);
  });
}

/** The stored file of a logo by its public id, for `GET /api/v1/logos/:logoId`. */
export async function findLogo(
  db: DbOrTx,
  logoId: string,
): Promise<{ storageKey: string; contentType: LogoType; size: number; sha256: string } | null> {
  const [row] = await db
    .select({
      storageKey: branding.logoStorageKey,
      contentType: branding.logoContentType,
      size: branding.logoSize,
      sha256: branding.logoSha256,
    })
    .from(branding)
    .where(eq(branding.logoId, logoId));
  if (!row?.storageKey || !row.contentType || !row.sha256) return null;
  return {
    storageKey: row.storageKey,
    contentType: row.contentType as LogoType,
    size: row.size ?? 0,
    sha256: row.sha256,
  };
}
