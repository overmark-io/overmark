import { ApiError, ID_PATTERN } from "@overmark/shared";
import { type AnyColumn, type SQL, sql } from "drizzle-orm";

// Keyset cursors (review D7, E11; comments design §7.1). A cursor is
// base64url("<timestamp with 6 fraction digits, UTC>|<id>"); the page condition is the row
// comparison `(sort_column, id) < ($ts::timestamptz, $id)` and pages fetch `limit + 1`. The
// timestamp must carry microseconds: a JS `Date` (milliseconds) would skip rows later within the
// same millisecond.

/** `column` at full (microsecond) precision, in UTC, as text. */
export function exactTimestamp(column: AnyColumn | SQL): SQL<string> {
  return sql<string>`to_char(${column} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
}

export const EXACT_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;

export function encodeCursor(row: { at: string; id: string }): string {
  return Buffer.from(`${row.at}|${row.id}`).toString("base64url");
}

/**
 * A cursor is ours only if both parts are well formed: the id in the id alphabet, the time a
 * real instant (review N11: "2026-99-99…" or year 0000 matched the pattern and made Postgres
 * fail with a 500). Anything else is 400 `validation`.
 */
export function decodeCursor(cursor: string): { at: string; id: string } {
  const parts = Buffer.from(cursor, "base64url").toString("utf8").split("|");
  const [at, id] = parts;
  if (
    parts.length !== 2 ||
    !id ||
    !at ||
    !ID_PATTERN.test(id) ||
    !EXACT_TIMESTAMP.test(at) ||
    !isRealInstant(at)
  ) {
    throw new ApiError("validation", "Invalid cursor.");
  }
  return { at, id };
}

/** `YYYY-MM-DDTHH:MM:SS.ffffffZ` names an existing instant from year 1 on. */
export function isRealInstant(value: string): boolean {
  const year = Number(value.slice(0, 4));
  if (year < 1) return false;
  const millis = Date.parse(`${value.slice(0, 23)}Z`);
  if (Number.isNaN(millis)) return false;
  // Date.parse rolls over impossible dates in some engines; compare the parts back.
  return new Date(millis).toISOString().slice(0, 19) === value.slice(0, 19);
}

/** `(sortColumn, idColumn) < (cursor)`: the rows after the cursor in a newest-first walk. */
export function afterCursor(sortColumn: AnyColumn, idColumn: AnyColumn, cursor: string): SQL {
  const c = decodeCursor(cursor);
  return sql`(${sortColumn}, ${idColumn}) < (${c.at}::timestamptz, ${c.id})`;
}
