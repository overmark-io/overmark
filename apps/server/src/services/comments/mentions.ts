import { type DbOrTx, newId, schema } from "@overmark/db";
import {
  type Actor,
  ApiError,
  MAX_MENTIONS_PER_BODY,
  type MentionRef,
  type Person,
  parseMentions,
} from "@overmark/shared";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import type { ProjectRow } from "../access";
import { isPublicGuest, listPeople } from "./people";
import type { Principal } from "./visibility";

// Mention rows (comments design §6.2). Validation runs in the service, inside the write's
// transaction and before the row is written: every token must name someone `listPeople` would
// list for the writer, so writing a mention probes nothing the autocomplete does not show.
// `recordChange` then stores the set and reports who is newly mentioned.

const { comment, mention, member, projectGuest, projectMember, user } = schema;

/** The body a set of mention rows belongs to: the comment's own (`replyId` null) or a reply's. */
export interface BodyRef {
  commentId: string;
  replyId: string | null;
}

const key = (p: { type: string; id: string }) => `${p.type}:${p.id}`;

/**
 * Validates the mention tokens a body write adds and returns them (the newly mentioned, for the
 * `mention` limit). With `existing` (an edit), tokens that already have a mention row on that
 * body are kept without validation (review M4): someone else's earlier mention, or one of a
 * person who has since left, does not block an edit that leaves it in place.
 *
 * More than 20 distinct tokens → 400. A public guest may add none. Any added token not in
 * `listPeople(tx, actor, project)` → 400 with `details.mentions` listing them (the same answer
 * whether the id exists, belongs to another project or is random). A mention of oneself is
 * ignored.
 */
export async function validateMentions(
  tx: DbOrTx,
  actor: Actor,
  project: ProjectRow,
  me: Principal,
  body: string,
  existing: BodyRef | null = null,
): Promise<MentionRef[]> {
  const all = parseMentions(body);
  if (all.length === 0) return [];
  if (all.length > MAX_MENTIONS_PER_BODY) {
    throw new ApiError(
      "validation",
      `A comment can mention at most ${MAX_MENTIONS_PER_BODY} people.`,
      { issues: [{ path: ["body"], message: "too many mentions" }] },
    );
  }
  const kept =
    existing === null ? new Set<string>() : new Set((await currentSet(tx, existing)).map(key));
  const added = all.filter((m) => !kept.has(key(m)) && !(m.type === me.type && m.id === me.id));
  if (added.length === 0) return [];
  if (isPublicGuest(actor)) {
    throw new ApiError("validation", "Public visitors cannot mention people.", {
      issues: [{ path: ["body"], message: "mentions not allowed" }],
      mentions: added.map((m) => `@[${m.type}:${m.id}]`),
    });
  }
  const listed = new Set(
    (await listPeople(tx, actor, project, { limit: null, only: added })).map(key),
  );
  const refused = added.filter((m) => !listed.has(key(m)));
  if (refused.length > 0) {
    throw new ApiError("validation", "Some mentioned people cannot be mentioned here.", {
      issues: [{ path: ["body"], message: "unknown mention" }],
      mentions: refused.map((m) => `@[${m.type}:${m.id}]`),
    });
  }
  return added;
}

async function currentSet(tx: DbOrTx, body: BodyRef): Promise<MentionRef[]> {
  const rows = await tx
    .select({ type: mention.personType, id: mention.personId })
    .from(mention)
    .where(
      and(
        eq(mention.commentId, body.commentId),
        body.replyId === null ? isNull(mention.replyId) : eq(mention.replyId, body.replyId),
      ),
    );
  return rows.map((r) => ({ type: r.type as MentionRef["type"], id: r.id }));
}

/**
 * Replaces the mention rows of one body with the tokens of `text` (under the thread's row lock)
 * and returns who is newly mentioned. A token that already has a row keeps it; a new token of
 * the writer themself is ignored. Validation (the 400s) happened in the service before.
 */
export async function syncMentions(
  tx: DbOrTx,
  body: BodyRef,
  text: string,
  me: Principal,
): Promise<MentionRef[]> {
  const before = await currentSet(tx, body);
  const beforeKeys = new Set(before.map(key));
  const next = parseMentions(text).filter(
    (m) => beforeKeys.has(key(m)) || !(m.type === me.type && m.id === me.id),
  );
  const unchanged = before.length === next.length && next.every((m) => beforeKeys.has(key(m)));
  if (!unchanged) {
    if (before.length > 0) {
      await tx
        .delete(mention)
        .where(
          and(
            eq(mention.commentId, body.commentId),
            body.replyId === null ? isNull(mention.replyId) : eq(mention.replyId, body.replyId),
          ),
        );
    }
    if (next.length > 0) {
      await tx.insert(mention).values(
        next.map((m) => ({
          id: newId(),
          commentId: body.commentId,
          replyId: body.replyId,
          personType: m.type,
          personId: m.id,
          createdAt: sql`clock_timestamp()`,
        })),
      );
    }
  }
  return next.filter((m) => !beforeKeys.has(key(m)));
}

/**
 * The people mentioned in the given bodies, names resolved now, `staff` per the thread's
 * project. Keyed by `commentId` (the comment's own body) or `commentId:replyId`.
 */
export async function mentionedPeople(
  tx: DbOrTx,
  commentIds: string[],
): Promise<Map<string, Person[]>> {
  const out = new Map<string, Person[]>();
  if (commentIds.length === 0) return out;
  const rows = await tx
    .select({
      commentId: mention.commentId,
      replyId: mention.replyId,
      type: mention.personType,
      id: mention.personId,
      userName: user.name,
      guestName: projectGuest.name,
      staff: sql<boolean>`(${mention.personType} = 'user' and (
        exists (select 1 from ${projectMember} where ${projectMember.projectId} = ${comment.projectId}
                and ${projectMember.userId} = ${mention.personId} and ${projectMember.role} in ('admin', 'moderator'))
        or exists (select 1 from ${member} join ${schema.project} on ${schema.project.organizationId} = ${member.organizationId}
                where ${schema.project.id} = ${comment.projectId} and ${member.userId} = ${mention.personId})))`,
    })
    .from(mention)
    .innerJoin(comment, eq(comment.id, mention.commentId))
    .leftJoin(user, and(eq(mention.personType, "user"), eq(user.id, mention.personId)))
    .leftJoin(
      projectGuest,
      and(
        eq(mention.personType, "guest"),
        eq(projectGuest.id, mention.personId),
        eq(projectGuest.projectId, comment.projectId),
      ),
    )
    .where(inArray(mention.commentId, commentIds))
    .orderBy(mention.createdAt, mention.id);
  for (const r of rows) {
    const name = r.type === "user" ? r.userName : r.guestName;
    if (name === null) continue; // a person who no longer exists: the token stays text
    const k = r.replyId === null ? r.commentId : `${r.commentId}:${r.replyId}`;
    const list = out.get(k) ?? [];
    list.push({ type: r.type as Person["type"], id: r.id, name, staff: Boolean(r.staff) });
    out.set(k, list);
  }
  return out;
}
