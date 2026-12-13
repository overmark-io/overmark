import { type DbOrTx, schema } from "@overmark/db";
import { originAllowed } from "@overmark/shared";
import type { WidgetInstall } from "@overmark/shared/types";
import { desc, eq, sql } from "drizzle-orm";

// Where the widget was seen (dashboard design SA7): the allowed origins that fetched a project's
// widget config. Written by `GET /w/:publicKey/config` after the Origin check passed, never for
// a refused origin (anyone can send any Origin) and never for the instance's own.

const { widgetOriginSeen } = schema;

/** Rows kept per project: the most recent by `last_seen_at`. */
export const INSTALLS_CAP = 50;
/**
 * With the list full, a new origin may push the least recently seen one out only when no origin
 * of the project was first seen within this window (review M2): with a wildcard or bare-loopback
 * entry anyone can send made-up allowed origins, and this caps them at one new row a minute, so
 * a site that loads the widget now and then stays listed.
 */
export const EVICT_INTERVAL_S = 60;
/** A repeat sighting within this window writes nothing. */
export const NOTE_INTERVAL_MS = 5 * 60 * 1000;
const MAX_REMEMBERED = 10_000;

export type { WidgetInstall };

export interface OriginNotes {
  /**
   * Records `origin` for the project unless this process wrote it within the last 5 minutes.
   * Returns the write (or null when skipped); callers fire and forget it outside any
   * transaction.
   */
  note(db: DbOrTx, projectId: string, origin: string): Promise<void> | null;
}

/**
 * The origin as the browser's URL parser writes it (lower-case scheme and host, default port
 * dropped), so `HTTP://Shop.test` and `http://shop.test` are one row. Null when it is no
 * http(s) origin.
 */
export function normalizeOrigin(origin: string): string | null {
  try {
    const url = new URL(origin);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    return url.origin;
  } catch {
    return null;
  }
}

export function createOriginNotes(now: () => number = Date.now): OriginNotes {
  const last = new Map<string, number>();
  return {
    note(db, projectId, raw) {
      if (raw.length < 1 || raw.length > 300) return null;
      const origin = normalizeOrigin(raw);
      if (!origin || origin.length > 300) return null;
      const key = `${projectId}|${origin}`;
      const t = now();
      const prev = last.get(key);
      if (prev !== undefined && t - prev < NOTE_INTERVAL_MS) return null;
      last.set(key, t);
      if (last.size > MAX_REMEMBERED) {
        for (const [k, v] of last) if (t - v >= NOTE_INTERVAL_MS) last.delete(k);
      }
      return recordOrigin(db, projectId, origin);
    },
  };
}

/**
 * Upserts the sighting and drops the project's rows beyond the 50 most recent (this origin plus
 * the 49 most recent others; the DELETE sees the table as it was before the upsert, so the
 * sighting itself is kept by name). A known origin always updates. A new one is written only
 * while the list has room, or when no origin of the project was first seen in the last
 * `EVICT_INTERVAL_S` seconds. A per-project advisory lock serialises sightings, so a burst of
 * new origins cannot pass the rule together.
 */
export async function recordOrigin(db: DbOrTx, projectId: string, raw: string): Promise<void> {
  const origin = normalizeOrigin(raw);
  if (!origin) return;
  await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`origin-seen:${projectId}`}))`);
    await tx.execute(sql`
    with present as (
      select count(*) as n, max(first_seen_at) as newest,
        bool_or(origin = ${origin}) as known
      from widget_origin_seen where project_id = ${projectId}
    ),
    upserted as (
      insert into widget_origin_seen (project_id, origin)
      select ${projectId}, ${origin} from present
      where coalesce(known, false) or n < ${INSTALLS_CAP}
        or newest < now() - make_interval(secs => ${EVICT_INTERVAL_S})
      on conflict (project_id, origin) do update set last_seen_at = now()
      returning origin
    )
    delete from widget_origin_seen
    where project_id = ${projectId}
      and origin not in (select origin from upserted)
      and origin not in (
        select origin from widget_origin_seen
        where project_id = ${projectId} and origin <> ${origin}
        order by last_seen_at desc, origin
        limit ${INSTALLS_CAP - 1}
      )
      and exists (select 1 from upserted)`);
  });
}

/** Newest first; `allowed` is checked against the project's domains as they are now. */
export async function list(
  db: DbOrTx,
  project: { id: string; allowedDomains: string[] },
): Promise<WidgetInstall[]> {
  const rows = await db
    .select()
    .from(widgetOriginSeen)
    .where(eq(widgetOriginSeen.projectId, project.id))
    .orderBy(desc(widgetOriginSeen.lastSeenAt), widgetOriginSeen.origin)
    .limit(INSTALLS_CAP);
  return rows.map((r) => ({
    origin: r.origin,
    firstSeenAt: r.firstSeenAt.toISOString(),
    lastSeenAt: r.lastSeenAt.toISOString(),
    allowed: originAllowed(project.allowedDomains, r.origin),
  }));
}
